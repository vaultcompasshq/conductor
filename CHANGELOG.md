# Changelog

Notable changes to conductor. Format based on
[Keep a Changelog](https://keepachangelog.com/). What a version number
promises is the same contract the guard repositories use: the action tag and
the published package version are two numbers, and an action-only release
moves the tag while the package stays where it is.

This file starts at 0.4.1. Releases before it are described by their GitHub
release notes, which are generated from the commit history. It exists from
here because `scripts/lib/release-kind.mjs` now requires an entry before it
will classify a tag as an action-only release: a tag with no entry is far more
likely to be a version bump someone forgot to commit than a deliberate one.

## [Unreleased]

- Documentation only: the README Quick start now names gitleaks and osv-scanner beside the npm install, says how to switch those gates on later, says what a clean line examined, names `.github/workflows/guardrails.yml`, and lists commit, first pull request, merge and second pull request. The hook step is no longer headed optional. The advisory recipe says to add the install step when those two gates are enabled. A short glossary sits near the top, and a report-only start is named where CI adoption is described.

## [1.7.0] - 2027-01-02

**This is a minor release, not a patch, because `conductor init --hook` and
`--adopt` inputs that were accepted are now refused.**

### Security

- `conductor init --hook` no longer installs a hook that checks nothing. When no gate would run at commit under `.guardrails.yaml` (none found on the machine, all switched off, or all at a later stage), the hook is refused with the new reason `no-commit-stage-gate` and the command exits 2; the policy file is still written. Before, the hook was installed, every commit went through with no gate run, and init exited 0. On Windows, where no gate is found, that was every `init --hook` with no policy file yet. It is also asked on a re-run over conductor's own hook: that hook is left in place and init says that it runs no gate.
- The same refusal covers a policy file that does not parse, in its own words: a hook there blocks every commit.
- `conductor init --hook --adopt` is refused (`adopt-would-drop-gate`) unless the policy has every gate the replaced hook runs enabled, enforced and at stage `commit`; one hook can run two, as `intent-guard hook install --with-vault-guard` writes it. Before, a working vault-guard hook could be replaced by one that did not run vault-guard. An intent-guard hook is refused under the policy init writes, where that gate runs at `ci`. The gates' settings are not compared: an adopt prints a warning with the `command` and `options` that replace the old hook's command line.

**What this does not reach.** One hook serves every linked work tree, and each commit reads that work tree's own policy file, so a work tree whose copy switches every gate off still commits unchecked and init cannot see it. A repository where conductor 1.6.0 or earlier installed the hook over such a policy keeps it: run `conductor init --hook` again to be told, which also puts back a lost manifest record of an unedited hook, then fix the policy file or run `conductor init --revert`.

### Added

- `conductor init` says what will not be checked, with no change to its exit code: no gate found at all, `dependencies` or `secrets` off, at a later stage or at `enforce: false`, a gate the existing file switches off that is installed now, and, with `--hook`, an enabled commit-stage gate that is not found.
- For a new policy file, `conductor init` prints one line per gate with where it was found or looked for, and says when the vulnerabilities gate is on and git tracks no lockfile.
- `conductor init` on Windows says that Windows is not supported yet.
- `conductor run --stage commit` prints one more line on stderr when no gate is enabled at commit: this commit was checked by no gate, and why. The report and the exit code are unchanged.
- `conductor init --json` carries `hookRefusal` (`hookInPlace`, `policyParses`) when the hook was refused.

### Changed

- The last line of a refused `init --hook` no longer says that no gate runs at commit when a hook is already there, or that `conductor run` reads a policy file that does not parse.
- The `gate-hook` refusal sends nobody to `--adopt` when that would be refused too; it says what the policy file needs first.
- `conductor init` says `create` for a `.gitignore` that is not there yet, and prints the note about judging all of git history first.

- Documentation only: the README now has a section after Quick start that points to conductor-assess, with the setup block copied from that package, including the gitignore line that is one line ahead of the README shipped in 1.0.0.
- Documentation only: the doctor test that reads global install forms from the README leaves out the conductor-assess setup section, so that block is not treated as a doctor upgrade command.
- `conductor doctor` says `this command, not installed in this project` where it said `a global install`, which was not true of an `npx` run.
- The `pr-comment-marker` examples are HTML comments, and the input descriptions of the Action and the reusable workflow say the marker is the comment's first line, matched as a substring.
- Documentation only: docs/upgrading.md covers lightweight as well as annotated release tags, the README and the reusable workflow no longer call the comment the only place an advisory finding shows, and three entries in docs/INVARIANTS.md name the release that shipped them instead of "Unreleased".
- The README recipes, docs/adopter-runbook.md and the reusable workflow `.github/workflows/gates.yml` now name the Action of v1.6.0 by commit id (from v1.5.0).
- Documentation only: the README's caller example for the reusable workflow now names a commit, the one on `main` where the workflow first names the Action of v1.6.0, where it showed a placeholder. The workflow has been run on a GitHub-hosted runner from a calling repository, on a same-repository pull request: with no findings the verdict was `pass`; with four blocking findings and `advisory: true` it was `advisory-blocked (4)`, the job stayed green, the comment was updated in place, and a later job of the caller read the `verdict` output. Not yet run: a pull request from a fork, a gate that could not run, a runner other than Linux X64, and `install-external-gates: false`. The README says so in place of "has not yet been run".
- Documentation only: the README sample of a blocked `conductor run` is the output of conductor 1.6.0 with dep-guard 0.24.0, vault-guard 1.17.0 and intent-guard 1.15.0, captured on a scratch repository with one fake secret and lodash pinned at 4.17.20.

### Fixed

- The pull request comment, when the Fetch the trust base step stops, now names that step's summary reason, including a checkout that does not contain the pull request and a working directory git can read as a repository of its own, rather than saying the base branch could not be prepared. The second sentence no longer names contents: read as a cause of every such stop.
- The job log and the step summary, when a SARIF log was written, say that a job calling the reusable workflow cannot add an upload-sarif step, because that workflow uploads no SARIF log.

## [1.6.0] - 2026-12-30

**A minor release: the Action's `verdict` output says `could-not-run` on
runs that used to leave it empty, two gate defaults move, and there are two
new things to use, the `conductor doctor` command and a reusable workflow for
the advisory job.** The Action's defaults are now vault-guard 1.17.0 (from
1.16.0) and intent-guard 1.15.0 (from 1.14.0); dep-guard stays at 0.24.0. The
`conductor-version` default moves to 1.6.0, and the tag constants of the
backward-pin rule move with the defaults. The floors that hold on every event
stay where v1.5.0 put them. The rest makes a first run easier to act on: a
run that could not run now says what to do next, and the counts in the report
add up.

Behaviour changes, stated plainly:

- **The Action's `verdict` output is `could-not-run` where it was empty**,
  when the Action stops before conductor runs: an input it refuses, a failed
  install, a base branch it cannot fetch, a checkout it refuses. A workflow
  that tested for an empty `verdict` to notice such a run has to test for
  `could-not-run`. Every such step failed before and still fails. The first
  entry under Changed lists the runs that still leave it empty.
- **vault-guard 1.17.0 can newly block.** Eight rules that find a key by its
  name now also read an assignment that carries a type, such as
  `const API_KEY: &str = "..."`. In the other direction, a value that says in
  words that it is not a credential is reported at `low` instead of `high`
  under `api-key-generic` and `secret-generic`, so it stops blocking at the
  default threshold. See vault-guard's CHANGELOG, section 1.17.0.
- **intent-guard 1.15.0 stops blocking some changes.** A critical constraint
  or an `out_of_scope` item that matched only by one loosely contained word
  of a longer rule is now reported as a possible match and does not block.
  Nothing new blocks. A rule you rely on belongs in `protected_paths`. See
  intent-guard's CHANGELOG, section 1.15.0, for example rules.
- **On a pull request**, a `conductor-version` below 1.6.0, a
  `vault-guard-version` below 1.17.0 or an `intent-guard-version` below
  1.15.0 is refused by the backward-pin rule; remove the input or raise it
  to the default.

On upgrade: an Action at v1.6.0 with all four version inputs left unset
needs no workflow change, unless something reads an empty `verdict`. The
pre-commit hook `conductor init --hook` writes changed its last line on exit
2; re-run `conductor init --hook` to get it. See
[Upgrading to v1.6.0](docs/upgrading.md#upgrading-to-v160).

Known limits:

- intent-guard 1.15.0's own text output says, for a match it lowered, which
  path matched and how to block on it. conductor reads the gate's JSON and
  does not print that line: the finding is in the report, not blocking,
  without the advice. In the same way conductor does not say that
  vault-guard lowered a finding because its value reads as a placeholder; it
  shows the finding at `low`.

### Added

- A reusable workflow, `.github/workflows/gates.yml`, for a repository that would otherwise carry its own copy of the README's advisory job. A caller's workflow is short, 13 lines in the README's example: `on: pull_request`, a job that grants `contents: read` and `pull-requests: write`, `uses: vaultcompasshq/conductor/.github/workflows/gates.yml@` and a full commit id, and `with: advisory: true`. The job inside is the recipe's three steps, with the adopter runbook's install of gitleaks and osv-scanner before the last: checkout with the whole history and no persisted credentials, setup-node, and the Action, named by the commit id of the last released tag (the same id as the README's recipes; a test holds the two together). Inputs, all optional: `advisory` (default false, as in the Action), `pr-comment` (default true, unlike the Action), `pr-comment-marker`, `stage`, `preview`, `working-directory`, `install-external-gates` (default true), `runs-on` (one label, default `ubuntu-latest`), `node-version` (default 22.23.4) and `timeout-minutes` (default 30). The four version inputs are not offered: the workflow ref is the single pin. One output, `verdict`, the Action's verdict token, so a later job of the caller can tell a finding from a run that could not run. The check a caller sees is named after the calling job and this workflow's job, for example `gates / conductor`, and a required check must use that whole name. With `install-external-gates` true the job installs gitleaks and osv-scanner at the versions and sha256 checks docs/adopter-runbook.md pins (a test holds the two scripts equal), on a Linux X64 runner only; on any other runner the step is skipped and the runner must have both on PATH. A failed download or checksum fails the job. The workflow uploads no SARIF log; a repository that wants code scanning alerts, or needs a step of its own before or after the gates, keeps the Action in a job of its own. It adds nothing to and takes nothing from the pull-request trust boundary: on a same-repository pull request the calling workflow file, and so the ref it names, is the pull request's own. It is not a package, the Action is unchanged, and `conductor run` reports and exits as before. v1.6.0 is the first tag that contains the file, and at that tag's own commit the workflow still names the Action of v1.5.0; so the README shows a placeholder where the commit id goes, until a commit on `main` has the workflow naming v1.6.0. The workflow has not yet run on a hosted runner. See "The advisory job as a reusable workflow" in the README.
- `conductor doctor` (issue 185): one line each for conductor, dep-guard, vault-guard and intent-guard, with the installed version, the published one and a state: `current`, `behind`, `not-installed`, `disabled`, `policy-command-not-run`, `version-unknown` or `lookup-failed`, and for an installed version newer than the published one `inside-window`, `not-comparable` (a prerelease), `deprecated` or `not-published`. For example `dep-guard 0.11.1 (PATH), published 0.23.1: behind. Upgrade: npm install -g @vaultcompass/dep-guard@0.23.1`. The installed copy is the one a `conductor run` with no trust base would use, found the same way (a policy `command:`, then `node_modules/.bin`, then `PATH`), but doctor starts no program the repository holds or names: the only thing it executes is a gate binary found on `PATH` outside the repository (outside a git repository gitleaks and osv-scanner too), to ask its version, killed with SIGKILL if it has not answered in 10 seconds. A gate in `node_modules/.bin` is not run, and its version is read from its package's `package.json`; a gate whose policy entry names a `command:` is reported as `policy-command-not-run` unless `--run-policy-commands` is passed; a gate the policy does not enable is `disabled` and not looked for, here or on the registry; a copy on `PATH` inside the repository is not run, where inside is decided by which directory a path is and not by how it is spelled. It starts no git either: the repository root is found with the file system alone, as the nearest directory upward with a `.git` entry of any kind, and for the decision not to run a program the repository is every directory above that has one, counted above the working directory both as it was named and as it really is, so a nested checkout cannot run a program its parent tree holds, nor can a directory reached through a link; with no `.git` entry above, only a copy under the working directory is refused. A gate it does run is started by its resolved path, with the name it was found under as `argv[0]`, from a directory outside the repository, with a `PATH` that has no entry inside it and without `OLDPWD`, `INIT_CWD` and `NODE_PATH`; the rest of the environment is passed through. `--run-policy-commands` runs the program the policy names and no other, and only when it is named like the gate or its arguments look like a script handed to an interpreter: anything else, `pnpm exec dep-guard` say, may answer with a version that is not the gate's and is `version-unknown`. A `command:` that names a file that does not exist is `not-installed`, with no install command. When the real path of the working directory cannot be read, no program is run at all. Outside a git repository the first line says `No policy was read`, the gates are looked for on `PATH` only, one that is not installed does not change the exit code, and gitleaks and osv-scanner are listed as found or not, asked their version on the same terms as a gate and not compared. The policy file is read only up to 64 KiB, and one that is not used (a link, too large, not a valid policy) is named with the reason and makes the exit code 2. The version read from a `node_modules` `package.json` is not verified against the program beside it. Published means the newest release on the public npm registry that is at least 7 days old. The 7 days are doctor's own fixed window, not dep-guard's `minAgeDays` setting, and the last line of the output says so; a newer, younger release is named and not recommended, and prereleases and deprecated versions are not counted. The command for a package that is behind is a project install or a global one according to where the copy was found: a project install uses the project's package manager (`pnpm add -D -w` at the root of a pnpm workspace), a global one is always `npm install -g`. A lookup that fails is `lookup-failed`, never `current`, and does not hide the other lines; one fails too when the registry's clock and this machine's are more than a day apart. Exit 0 when there is nothing to do, 1 when a package is behind or deprecated or, inside a git repository, a gate is not installed, 2 when a lookup failed, an installed version could not be read or is not published, or the policy file could not be used; `disabled` and `policy-command-not-run` do not change the exit code. `--json` prints the same as one object (`conductor-doctor/1`). It is the only command in which conductor itself makes a network request: at most four GET requests to registry.npmjs.org, one per package name, and nothing else is sent; a registry setting is not read, so a private mirror is not asked. `conductor run` and `conductor init` are unchanged and make no request of their own; the gates a run starts make theirs. It installs and changes nothing. The command is provisional (docs/release/stability-policy.md). See docs/commands.md.

### Changed

- Change in behaviour: the Action's `verdict` output is now `could-not-run` where it used to be empty (the stability policy now says that which runs leave the output empty is not part of the promised surface, and that a minor release may write a token where there was none): when the validate step refuses an input, when the install step fails before its signature audit (an npm that is missing or too old, a failed `npm install`), when the base branch cannot be fetched, when the fetch step refuses the checkout (a `working-directory` in or under a directory of ordinary files that git could read as a repository, or a checked-out commit that does not contain the pull request), and when the installed conductor fails its help request and its run then exits with a status other than 0 or 1, as one that cannot be started does (that step keeps the status). The job summary, which had nothing on those runs, gets one line, for example `conductor verdict: could-not-run (the "Validate the pinned versions" step failed: an input is not an exact version (dep-guard-version))`. It names the step and the reason in fixed words and never repeats an input's value, a branch name or npm's output; those are in the job log. A workflow that tested for an empty `verdict` to notice such a run has to test for `could-not-run` instead. The output is still empty when the installed `conductor-version` predates the token, or when its help request failed and its run then exited 0 or 1; it is also empty when the runner could not start a step (a `working-directory` that does not exist) or killed one before it could write. Nothing passes that did not pass before: every such step still fails. When the signature audit fails and a runner file cannot be written, the step now keeps the audit's own exit status, where it used to exit 1. A failed signature audit reports what it did. With `pr-comment: true`, a failed base-branch fetch is now headed `Conductor could not run.` like the other failures, instead of `Conductor did not produce a report on this run`.
- The Action's default `vault-guard-version` moves to 1.17.0 (from 1.16.0) and `intent-guard-version` to 1.15.0 (from 1.14.0), with their tag constants of the backward-pin rule; dep-guard stays at 0.24.0. What each newer gate changes is in the list above. On a pull request an input below the new default is refused; the floors that hold on every event do not move (conductor 1.5.0, dep-guard 0.24.0, vault-guard 1.16.0, intent-guard 1.14.0). Neither gate adds a note code, and neither changes a field conductor reads. This repository's `@vaultcompass/vault-guard-core` devDependency moves to 1.17.0, so the test that holds the summary's note lists to the installed gates reads the versions the Action installs.
- The summary above the pull request comment and in the job summary now lists a repeated note once. Under `Limits of this run`, a note id that one gate gives more than once is one line with the count and the message, for example ``- dependencies (dep-guard), note multiple-lockfiles, 4 times: `...` ``, where the first of them was; before, each had its own line, and repeats could fill the ten lines the section has. Notes with one id and different messages are one line too, which then reads `4 times, the first:` before the first one's message. Each gate's notes fold on their own, so an id from two gates is two lines. Two notes that were the same word for word used to show as one line with no count, and now show `2 times`. The ten-line limit counts these lines, and the `and N more in the full report` line counts the notes left out. A note that comes once prints as before. The notes behind a folded line are each still on their own line in the full report, which the pull request comment carries when `pr-comment` is `true`. With `pr-comment` off, the default, the job summary has the folded line only and the job log does not print the report; the SARIF log has conductor's own notes and intent-guard's warning but not the other gate notes, so for a repeated dep-guard or vault-guard note only the first message is shown on such a run, where the job summary used to list them within its ten lines. `conductor run --verbose` prints each one. The full report under the comment's summary, the text report, the SARIF log, the JSON output, the exit codes and the verdict are unchanged.
- The text report prints the full commit ids after `also in` on a gitleaks finding, where it printed seven characters. `.gitleaksignore` matches a full id only, so an entry made from the printed one was ignored and the finding kept blocking. The `existing findings:` section and the docs now say to use the finding's fingerprint, and the same line with each `also in` id in front. No line of the report is added, removed or moved, and no count, exit code, verdict token, SARIF or JSON key changes.
- What `conductor init --hook` says when it leaves an existing hook alone no longer switches off the project's own check when followed. It said to run conductor as its own command and not behind `&&`; after a semicolon the hook exits with conductor's status alone, so a commit the project's own check failed on went through. For simple-git-hooks and yorkie it now says to join conductor on the end with `&&`, after taking out a trailing comment, and gives a form in parentheses for an entry that uses `exec`, `exit` or `set -e`. For a sh hook it says to leave the hook's own lines as they are, put them between a `(` line, below the `#!` line, and a `)` line, and add `[ $? -eq 0 ] && conductor run --staged --stage commit || exit $?` directly below as the last line. The hook then still refuses every commit it refused before, and conductor also checks what a formatter or a code generator in the hook stages. An early `exit 0` guard between the parentheses, such as one that skips the hook in CI, now skips the hook's own lines only, and conductor still runs. If you followed the old advice, check your hook. docs/commands.md has an example of each.
- `conductor init --hook` no longer says husky will run `.husky/pre-commit` when package.json declares a husky older than 5, which takes its hooks from its own configuration and never runs that file. It says that commits are not checked and what to do. When the declared range does not name one major version (`latest`, `>=4`, `catalog:`) it says it could not tell. The `installed but inactive` line of `conductor init` and `conductor run`, and the refusal of a `.husky/pre-commit` that conductor did not write, say the same, where they promised that husky's install would make the file run. The file is still written, and the exit code is unchanged.
- Documentation only: the README's Quick start now includes `conductor run`, how to read its result, and what to do when the first run is red; the adopter runbook gives, per gate, the command that prints what its baseline or ignore file needs, with an example entry for gitleaks and osv-scanner.

### Fixed

- The pre-commit hook's last line on exit 2 no longer says nothing was checked when another gate ran. It read "a gate could not run, so NOTHING was checked and this commit was not verified by any gate", also directly under another gate's `ok, exit 0` line. It now reads: "a gate could not run, so this commit was NOT verified: what any other gate reported above stands, but is not a clean result. If there is a report above, it says why. Fix that before committing." The commit is still blocked and the exit status is still passed through. The line for a conductor that could not start (exit 126 or 127) is unchanged. The hook text changed, so `conductor init --hook` updates an installed hook from 1.2.3 through 1.5.0 in place, with or without its manifest, as it does for earlier releases; a hook somebody edited is still refused, and `conductor init --revert` removes an old or a new hook as before. An installed hook keeps printing the old line until init is run again.
- A run that exits 2 because a gate could not run now says what to do. Such a run printed no next step, even when other gates had blocking findings. The text report now ends with one line per enforced gate that could not run (`what to do: first, <role> (<product>) could not run, and its section above the verdict says why. ...`, then `next, ...` for each further one), then one per enforced gate that blocked beside it, with the same two flags and the same address a blocked run's next-step line gives. The lines come after the closing verdict sentence, and after the preview under the proposed rules when there is one: the preview stays where this Action and older ones look for it, two lines under the verdict sentence. No line says the rest of the run is clean. The head block is unchanged: it still has no `next-step:` line on exit 2, which is what the Action reads. The lines are part of the text report, so they show wherever that report goes: a terminal or hook, a file written with `--output` or `--text-report`, and, with `pr-comment: true`, the folded full report in the pull request comment. The Action's step summary and job log do not show them, and neither does the SARIF log. A comment too long to post whole keeps them when it cuts the rest; an Action of 1.5.0 or earlier that installs this conductor cuts them together with the preview, or with the end of a report that is too long. Not changed: the "existing findings" section is still printed on exit 1 only.
- "the first K" and "and N more blocking" now add up to the blocking count. The named findings in the head block count findings on the count line and counted lines after it, and one osv-scanner advisory in several lockfiles is one line, so a report read `findings: 548 (536 blocking), the first 10:` and `and 520 more blocking`. K is now the number of blocking findings the lines shown stand for (ten lines, one of them `2 lockfiles`, is `the first 11`) and N is the rest. Both lines keep their shapes: K is never over 999, so lines that stand for more name fewer of them, and when one advisory alone is in 1,000 or more lockfiles K is 999 and N is the rest of the blocking count. The summary now checks that the named lines, K and N account for the blocking count, in this form or in the one older conductors print, and is not shown when they do not. The summary above the comment and in the step summary says "the first K" with the report's K. The "and N more" in its table cell counts findings the same way, so 14 advisories in 2 lockfiles each, three of them named, is `and 22 more` and no longer `and 25 more`; a named line that does not show how many findings it stands for gets `see the full report` in place of a number.
- The vulnerabilities gate says how many findings it has once ids that are aliases of each other are counted as one. osv-scanner lists one advisory under each database's id (a GHSA id and a GO or RUSTSEC id that name each other as aliases), and each id is a finding: 52 findings came to 40 on one Go project. When that happens the gate's facts line now carries `findings-alias-merged N`, counted per package, version and lockfile, and the SARIF run's details carry it too. It is not the number of distinct advisories: one advisory at two versions of a package, or in two lockfiles, counts two. The findings are not folded into one: the rule id and the fingerprint are per id, and code scanning alerts and the comparison with the base match on them. No finding, severity, exit code or other count changes. An Action older than this release that is told, through its `conductor-version` input, to install this conductor does not know the fact: on a run that carries it, that Action shows the full report without the summary table. Where such an Action does build its summary, it prints its own counts, by lines, so for 14 advisories in 2 lockfiles each it says "the first 10" and "8 more" beside 28 blocking.

## [1.5.0] - 2026-12-30

**A minor release: the Action's three gate defaults move, each of the four
version inputs gets a version floor that holds on every event, and `conductor run`,
`conductor init` and the Action's fetch step use only the repository a
`.git` entry names.** Several of these can turn a run that passed into a
failed one, so read the list below before moving the action ref. The
Action's defaults are now dep-guard 0.24.0 (from 0.23.1), vault-guard 1.16.0
(from 1.15.4 in v1.4.0; `main` carried 1.15.5 in between, see Changed) and
intent-guard 1.14.0 (from 1.13.1). The `conductor-version` default moves to
1.5.0, and the four tag constants of the backward-pin rule move with the
defaults. It is a minor, not a patch, because version inputs, checkouts and
directories that were accepted are now refused.

Behaviour changes, stated plainly:

- **A version input below the new default is refused on every event.**
  A `conductor-version` below 1.5.0, a `dep-guard-version` below 0.24.0,
  a `vault-guard-version` below 1.16.0 or an `intent-guard-version` below
  1.14.0 stops the Action's validate step with exit 1 before anything is
  installed, on push, schedule and merge-queue runs as well as on pull
  requests. Until now an older version was refused on a pull request only.
  Each of the three gate releases is the first of its gate with the checks
  this tag relies on, and an older gate chosen through an input would run
  without them. `conductor-version` has a floor of 1.5.0 for the same
  reason: an older umbrella chosen through the input would run without the
  checks this tag relies on. Remove the input, since the default is the
  version this tag ships, or raise it to that version or later. On a pull
  request the backward-pin rule answers first, with its own message and
  the same two remedies. A workflow that stays on an older action tag is
  not affected. The floor is in the Action only: a plain `conductor run`
  is not affected, and runs whatever gate it finds, as before.
- **dep-guard 0.24.0.** `--base` and `--trust-base` accept a closed list of
  names (a full ref name, a full commit id, a short name that is one branch
  and that no tag has, and `HEAD`); a bare tag name, a shortened commit id
  and `FETCH_HEAD` are now exit 2. A git or url source written in a
  manifest is reported under a new rule id, `non-registry-source`, instead
  of `lockfile-tamper`, so the dependencies gate's findings can carry a
  new rule id and fingerprint; entries a baseline already accepted carry
  over. See dep-guard's CHANGELOG, section 0.24.0, for the full list.
- **vault-guard 1.16.0**, a security release. `--trust-base` accepts the
  same kind of closed list of names. A baseline entry applies only while
  the whole source line of its finding is unchanged, so after the upgrade
  the secrets gate can report again a finding a baseline accepted, until
  the baseline is rewritten with `vault-guard baseline --write` and, for
  pull-request runs, merged to the base branch. See vault-guard's
  CHANGELOG, section 1.16.0, for the full list.
- **intent-guard 1.14.0.** `--trust-base` and `--base` accept the same kind
  of closed list of names, and a project that is a submodule can no longer
  be judged from the outer repository's pull requests. The contract schema
  does not change and every contract that was valid stays valid. See
  intent-guard's CHANGELOG, section 1.14.0, for the full list.
- **What the narrower base names mean under conductor.** On a pull request
  the Action hands `conductor run` a full commit id as the trust base, and
  conductor passes the same ref down to each gate, so a workflow that sets
  no `trust-base` input needs no change. A `trust-base` input on a push
  run, or a `--trust-base` given to `conductor run` by hand, that is a
  bare tag name, a shortened commit id or `FETCH_HEAD` now reaches gates
  that refuse it, and each is reported as could-not-run (exit 2). Pass a
  full ref name such as `refs/remotes/origin/main`, or a full commit id.
- **`conductor run`, `conductor init` and the Action's fetch step use only
  the repository a `.git` entry names.** A directory of ordinary files that
  git could read as a repository (`HEAD` with `refs` or `commondir`), at
  or above the working directory, `--project` or `working-directory` and
  below the nearest `.git`, is now exit 2 with its path, and a failed step
  in the Action. A run from the root of a checkout is not affected.
- **The Action's fetch step fails when the checkout does not contain the
  pull request**, as with the default checkout on `pull_request_target` or
  with `ref: main`. Check out the pull request's merge or head commit. The
  default checkout on `pull_request` is not affected.
- The rest of this section is what `main` gathered since 1.4.0: the
  inactive-hook line, the SARIF suppression counts, partial results from a
  dependencies gate that exits 2 with a report, the cap on an overlong
  field in a gate section, and the fixes under Fixed.

On upgrade: an Action at v1.5.0 with all four version inputs left unset
needs no workflow change, unless it runs on `pull_request_target` or checks
out something other than the pull request (see above). A workflow that sets
any of the four version inputs below the new default, `conductor-version`
below 1.5.0 included, must remove it or raise it, on every event. The pre-commit hook `conductor init --hook` writes changed in
one place (its git call that finds the repository root now carries
`-c safe.bareRepository=explicit`); re-run `conductor init --hook` from the
main checkout of each repository that has one to get it. See
[Upgrading to v1.5.0](docs/upgrading.md#upgrading-to-v150).

Known limits:

- This repository's own tests run against the gate versions on npm when
  the entry was written: dep-guard 0.23.1 and vault-guard 1.15.5 as
  devDependencies. The summary's closed lists of gate note codes hold the
  one note code each newer gate adds, read from the gates' sources:
  dep-guard 0.24.0's `base-same-as-head`, listed under "Limits of this
  run", and vault-guard 1.16.0's `baseline.entry_not_applied`, left in the
  full report because the finding it is about is reported and counted. A
  test builds a summary from a report that carries each. The test that
  reads every code out of the installed gates still reads 0.23.1 and
  1.15.5, so it does not yet show that the lists are complete for 0.24.0
  and 1.16.0; it will when the devDependencies move. A note code the lists
  do not know costs the summary above the comment
  (`Summary not shown: <reason>`), never the verdict or the report.
- The floor covers the four version inputs of the Action:
  `conductor-version` has a floor of 1.5.0 on every event, and the three
  gate inputs have theirs. It does not cover a gate a repository installs
  itself, a run outside the Action, or a workflow on an older action tag.

### Added

- `conductor run` and `conductor init` now say when the pre-commit hook init wrote is installed but git does not run it (issue 203). That happens when `core.hooksPath` is set, changed or unset after `conductor init --hook`, often globally by another tool's installer: git then runs its hooks from another directory, commits go through unchecked, and nothing said so. The line reads, for example, `conductor: the pre-commit hook conductor init wrote, .git/hooks/pre-commit, is installed but inactive: git looks for its pre-commit hook in <dir> (core.hooksPath), so a commit does not run it. Run "git config core.hooksPath .git/hooks" to make git run it in this repository.` `conductor run` prints it on stderr after the per-gate lines; init prints it among its notes, and in `notes` with `--json`. The `git config` command is printed only where running it changes the value git uses: with `--worktree` when `core.hooksPath` is set per worktree, and when the value comes from an included file, from a file that sets it twice or from the environment, the line says where it is set instead. The line never advises pointing git at a directory in the working tree. It also covers a `core.hooksPath` git cannot follow (`missing/../dir`), the main checkout's hook seen from a linked worktree, a husky whose generated directory is gone, and a hook that is where git looks but is not executable, which git skips: `... is installed but inactive: it is not executable, so git skips it and a commit does not run it. Run "chmod +x <path>" to make git run it.` (not on Windows, which has no execute bit). A path in the line is printed as ASCII with anything else escaped, and in quotes unless it is plain. Whether another hook runs conductor is judged by its text, so one that names `conductor run` and never reaches it is not reported. It is not printed when no manifest records a hook, when the hook git runs is init's own through husky or itself runs conductor, at `--stage ci`, with `--trust-base`, or when git does not answer. It never changes git config or moves a file, and the report, the findings, the exit codes, the verdict token and the SARIF log are unchanged. Because the hook is not running, a commit cannot show the line: you see it the next time you run either command yourself.
- The SARIF log carries each gate's own suppression counts (issue 142), so a consumer that tracks findings over time can tell that something was newly silenced when a finding disappears, rather than reading it as fixed. They are in the gate's run at `runs[].properties.details.suppressions`, keyed by mechanism: `baseline`, `ignorePaths` and `allowedPackages` for dep-guard; `baseline`, `inline` (inline ignore comments) and `ignoredFiles` for vault-guard; `osv-scanner.toml` for osv-scanner. `allowedPackages` counts package names and `ignoredFiles` counts files; the others count findings. A count the gate did not report is `null`, never 0, and for gitleaks and intent-guard, which report none, `suppressions` itself is `null`. osv-scanner prints a count only when it filtered something, so its count is `null` on a run that filtered nothing. A gate that ran and did not complete carries no `suppressions` key. Nothing else in the log changes, and neither do the text report, any finding, the verdict token or the exit code. The keys are described under SARIF in docs/design-notes.md.

### Changed

- The Action's default gate versions move to dep-guard 0.24.0, vault-guard 1.16.0 and intent-guard 1.14.0, with their tag constants of the backward-pin rule, and the validate step gains a floor for the four version inputs that holds on every event: `FLOOR_DEP_GUARD`, `FLOOR_VAULT_GUARD` and `FLOOR_INTENT_GUARD` in `action.yml`, at the same three versions, and `FLOOR_CONDUCTOR` at 1.5.0. An input below its floor is refused with exit 1 and a message that names the input, both versions and the two remedies (remove the input, or raise it). The check runs after the pull-request backward-pin rule and uses the same comparison, so an input it cannot compare is refused. The floors are separate constants from the tag constants: a later tag that ships a newer gate raises the tag constant and need not raise the floor. `conductor-version` has a floor of 1.5.0 on every event: on this tag a `conductor-version` input below 1.5.0 is refused on push, schedule and merge-queue runs too, so remove the input or raise it. The floor is in the Action only: a plain `conductor run` is not affected, and neither is a workflow that stays on an older action tag. This repository's devDependencies stay at dep-guard 0.23.1 and vault-guard-core 1.15.5, the versions on npm when this entry was written.
- Wording only: `conductor init`, the `existing findings:` section of the report and the README said a pull request is judged only on its own change. That is not true of the secrets gate: vault-guard reads the whole tree on a pull request, so a secret still in a committed file on the base branch blocks a pull request that did not touch it, until it is removed or accepted. The `conductor init` note (which now speaks of any run with no base, not only the first), the report line and the README now say so. The README also restates what a `paths:` filter would leave unscanned, and that no gate but the vulnerabilities one reports a split with the base. docs/adopter-runbook.md gains a list of what each gate reads on a pull request, including that merging the base into a branch can make the history gate report a secret already on the base again, and says that a `vault-guard: ignore-next-line` comment counts on the pull request that adds it. docs/limits.md says what the vault-guard and gitleaks scans read, and docs/commands.md what `--base` and `--trust-base` each decide. No gate, finding, count, exit code, verdict token, SARIF or JSON key changes.
- The Action's default `vault-guard-version` moves to 1.15.5 (from 1.15.4), with the vault-guard tag constant of the backward-pin rule. vault-guard 1.15.5 changes the pre-commit script that vault-guard itself writes for Windows cmd (ASCII text with CRLF line ends, and only exit status 0 passes); no scanner, rule, note code or JSON change was found between the published 1.15.4 and 1.15.5 packages, so the secrets gate under the Action reports what it did before, under the new version number, and no baseline needs regenerating. A pull request that pins `vault-guard-version` to 1.15.4 or lower is refused by the backward-pin rule on a pull-request run; remove the input or raise it to the default. The hook `conductor init --hook` writes is unchanged.
- CI and tests only, no behaviour change (issue 274): a new CI job, `hook-darwin-group`, runs tests/init.test.ts on a hosted macOS runner, so Darwin's admission of a directory group-writable by wheel or admin, and the hook's `find` checks under BSD find, now run on a hosted job. The job sets `CONDUCTOR_REQUIRE_DARWIN_GROUP_CASE=1`, under which that admission case fails, naming what is missing, instead of being skipped. Without the variable it runs or is skipped as before.
- Tests and a comment only, no behaviour change: a dependencies gate that exits 2 and also prints a report on stdout is now pinned as could-not-run through the CLI, in the text report, the SARIF log and the exit code, enforced and not, with and without `--trust-base`. The run raises `conductor/gate-failed` and nothing about the report's shape or its blocking count, even when the report claims a clean scan. The findings in that report are not counted, and are now shown as partial results (see the next entry); the reason the gate states in it is still quoted under `gate said:`. A comment in the source that said dep-guard prints no JSON on exit 2 was out of date and is corrected.
- When dep-guard exits 2 (could not run) and has still printed a report with findings, those findings are now shown, marked as partial results. dep-guard 0.23.1 does this when its deny list cannot read a lockfile; before, conductor said only that the gate failed, and a critical finding the gate had already made was nowhere in the report. Under the `conductor/gate-failed` finding the text report now has a line that starts `partial results, because this gate could not finish: 1 finding(s) (1 blocking) it reported before it stopped.`, then the gate's manifest counts when it gives them, then the findings, up to twenty without `--verbose`. The table above the pull request comment and in the step summary says the same in the gate's row. In the partial results one package name in several manifests, with the same rule, severity and message, is one entry with a count and the first three manifests. The verdict does not change: the gate is still `gate-error` and could-not-run, the partial findings count toward nothing, and the exit codes, the verdict token, the report's counts and the SARIF log are what they were. They are not in the SARIF log because code scanning can read an incomplete list as alerts that were fixed. On a gate that is not enforced, the `not enforced:` line then ends `What it reported above is partial, and does not fail the run.` instead of `Nothing was checked by it.`, and the line under `conductor/gate-failed` says the gate did not complete and that none of what follows is counted, instead of `Nothing was verified by this gate`. When the report's threshold is missing or not one conductor knows, the line says `blocking threshold not known` instead of a blocking count, and each finding is marked `finding`, neither `BLOCKING` nor `report`. This is for dep-guard and exit 2 only: every other gate, and dep-guard on any other could-not-run exit, reports what it did before. A report with no findings, or output that is not a well-formed report, adds nothing.
- The preview under the proposed rules now says, per gate, when the trust base was withheld (issue 135). dep-guard and vault-guard are not handed `--trust-base` in the preview, so that they read their own control files from the head; until now the preview block itself did not say so. Each of the two now has the line `trust base: withheld in the preview, so the control files of the head apply` directly under its header in the preview block, whether or not the gate started: the line says which control files apply, so it holds too for a withheld gate that failed before it ran and read nothing. A preview gate it was not withheld from (gitleaks, osv-scanner, or a gate refused before it started) has no such line. The line is in the text report only, and so in the pull request comment, which carries that report. A run without a preview prints what it did before, and the report above the preview block, the `conductor: preview` log lines, the SARIF log, the exit codes and the verdict token are unchanged.
- A gate section of the text report now cuts an overlong field: one shared cap applies to the section of a gate that ran, of one that could not run, to partial results and to the preview, with and without `--verbose`. Only two kinds of input print differently. A single field over 4,000 characters (a message, a path, a package name or version, a rule id, a severity, a drift category, a note, a line of stderr) is cut there and ends with, for example, `[truncated by conductor, 2000000 characters in total; read the SARIF report (--format sarif)]`; in a rule id, a severity, a drift category, a note id, a threshold, and an osv-scanner package and version the same words are joined with hyphens. Where the SARIF log does not carry the text whole (stderr, partial results, the preview, the gate's version, the threshold, the note on an intent gate's contract, a gate's own notes other than intent-guard's warnings, and a could-not-run detail or base-comparison path or reason that nothing in the log repeats) the notice says `run the gate on its own to see all of it` instead. Before, a 2 MB message was one 2 MB line. And with `--verbose` a section lists at most 200,000 findings and 200,000 lines of a gate's stderr, and then says how many more there are; before there was no limit. In a field the cap covers, a gate's text that itself contains `[truncated by conductor` is printed with a space after the bracket, so it cannot be the notice byte for byte; a look-alike letter or an invisible character inside those words is not caught. The cap does not cover the `gate said:` line, the file lists on the facts line, the head block's finding lines or a proposed line in the pull-request-mode block, so gate text there can still read like the notice. Everything else is printed as before, and the counts, the verdict token, the exit codes, the head block, and the SARIF and JSON output do not change: a count always counts findings, not lines shown. The step summary changes only for a field over the cap that it reads as one word. Where a rule id, a threshold, or an osv-scanner package or version has a space past character 4,000, there was no summary before and there is now a correct one. Where a reported finding's severity is over 4,000 letters, which no gate is known to print, there was a summary before and there is none now.

### Fixed

- The Action's fetch step fails when the checked-out commit does not contain the pull request's head commit, as with the default checkout on `pull_request_target` or with `ref: main`. Check out the pull request's merge or head commit. The default checkout on `pull_request` is not affected.
- `conductor run`, `conductor init` and the Action's fetch step use only the repository a `.git` entry names. A directory of ordinary files that git could read as a repository (`HEAD` with `refs` or `commondir`), at or above the working directory, `--project` or `working-directory` and below the nearest `.git`, is now exit 2 with its path, and a failed step in the Action. Every git call conductor makes, and the environment of every gate it starts, also carries `safe.bareRepository=explicit`. A run from the root of a checkout is not affected. Running conductor from inside a bare repository was already refused and now gets this message.
- The summary above the pull request comment and in the step summary is now built on a pull-request run where a gate could not run. On such a run the report's pull-request-mode line says the proposals of that gate are not known, a sentence the summary did not know, so it showed `Summary not shown: the report is missing a part the summary is read from` and only the full report. The summary now repeats that sentence above its table.
- The inactive-hook line (issue 203) prints "##[" in a path with a space inside it (`# #[`), and a path printed that way is not put in a command.
- `conductor init --hook` and `conductor init --revert` now use the hooks directory git uses, for every value of `core.hooksPath` (issue 237). init asks git where its pre-commit hook is (`git rev-parse --git-path hooks/pre-commit`). Before, it read the value and worked the directory out itself, and got these wrong: `~/dir`, `~user/dir` and `%(prefix)/dir`, which git expands, were taken as a directory of that literal name in the repository; white space at either end of the value, which git keeps, was dropped; an empty value was read as not set, though git then runs nothing from `.git/hooks`; and `link/../dir` was shortened to `dir` even when `link` is a symbolic link to somewhere else. With such a value `init --hook` wrote the hook where git never runs it, and `--revert` guarded the wrong directory, so an untracked, forged `.guardrails/manifest.json` could get a file in git's real hooks directory removed by its digest. Now the hook is written where git runs it, or refused as `hooks-path-outside-repository` when that is outside the repository (`~/dir` usually is, and an empty value is, because git then looks for `/pre-commit`), and `--revert` guards git's real hooks directory. A repository whose own directory name begins or ends with white space is handled too; init used to write beside it. If git gives no answer, `init --hook` and `--revert` stop with exit 2 and change nothing. This is low severity: `core.hooksPath` lives in `.git/config` or a global config file, which a clone never delivers, so only a repository or a machine set up with one of these values is affected. If yours is, the hook an earlier `init --hook` wrote is in the wrong place: run `conductor init --revert`, which removes it (an empty value) or refuses it as `manifest-hook-path-not-hook` and says how to remove it, then run `conductor init --hook` again. For every other value the directory is the one it was. A hooks directory that holds the whole repository (`/` for an empty value, or `~` with the home directory at or above the repository) is not guarded by `--revert`, which would otherwise refuse every entry, `.guardrails.yaml` included; init never writes a hook there. In a linked worktree with no `core.hooksPath`, `--revert` never removes the main checkout's hook, and the main checkout's hook is matched by real path. `--revert` refuses an entry that is not a hook at any hook location, including the main checkout's hook, whatever the matching.
- The vulnerabilities gate no longer blames osv-scanner.toml when osv.dev answers with an error (issue 298), and reads osv-scanner 2.4.0's wording of a failed query. When the database answered with an HTTP error status (osv-scanner's `client error: status="403 Forbidden" body=...` or `server error: status="500 Internal Server Error" body=...` line), the reason line under the gate now reads `the gate exited 127, which it uses for "could not run". osv-scanner's query to its vulnerability database (api.osv.dev) was answered with an error, by the database or by a proxy in front of it, so nothing was checked by it.`, and `gate said:` quotes that answer. The sentence does not say who answered, because a TLS-intercepting proxy that answers 403 with its own page prints the same line as the database's own 403. Before, with an `osv-scanner.toml` in the repository, `gate said:` quoted `Loaded filter from: <path>/osv-scanner.toml`, and without one the line was cut at 160 characters. osv-scanner 2.4.0, which local runs, the hook and self-hosted runners may have, words the same failures `error when retrieving vulns: ...` instead of 2.6.0's `Error during extraction: (extracting as vulnmatch/osvdev) ...`; both are now read, so an unreachable database or a refusing proxy on 2.4.0 gets the could-not-reach sentence too, where before it had no sentence and `gate said:` was cut before the cause. osv-scanner's `Loaded filter from:` line and its `<path> has unused ignores:` block are now informational for every failure, so they are never quoted as the reason. osv-scanner.toml is named only when the failure is about it: osv-scanner's `Ignored invalid config file at <path> because: ...` line (exit 130) is quoted even when the database was not reached as well; the request is then not quoted, though the finding's stderr still shows it. Each case is pinned against stderr captured from the osv-scanner 2.4.0 and 2.6.0 release binaries, with and without an `osv-scanner.toml`, except the 2.4.0 database-error cases, which are constructed from a captured 2.4.0 line shape and the captured 2.6.0 answer (2.4.0 on macOS would not accept the test certificate). Nothing from stderr enters either sentence. Wording only: the gate is still `gate-error` and could-not-run, the run still exits 2, and the finding, its fingerprint, the verdict token and the JSON and SARIF keys are unchanged; the job log and the SARIF notification for the gate repeat the new wording.
- A gate section of more than about 125,000 lines no longer crashes the report (issue 297). A gate that could not run prints its stderr into its section one line per line, and `--verbose` (which the Action always passes) prints every finding, so a long enough stderr or enough findings made the text report throw `Maximum call stack size exceeded`: the section was spread into one `push` call, past the number of arguments a call can take. The run then exited 2 with no report at all, and with `--format sarif --text-report` no SARIF log either, since the log is written only after the text report is rendered. The section, and the pull-request-mode block, are now appended one line at a time, and the step summary appends its lines about the run the same way. A run with `--format sarif` and no `--text-report` was not affected. Nothing else changes: the report's lines, the SARIF log, the exit codes and the verdict token are what they were for any report that rendered before.
- The vulnerabilities gate no longer stops on more than about 125,000 files of one kind (the rest of issue 297). Three of its lists were spread into one `push` call: the note for each tracked requirements file that is not pinned, the note for each lockfile the base tracks and the pull request no longer does, and, on a pull request, the proposal for each nested `osv-scanner.toml` that differs from the base. Past the number of arguments a call can take, the gate was reported as could-not-run (`unparseable-output`, `Maximum call stack size exceeded`), so the run exited 2 where the gate is enforced, with a report that blamed the gate's output and listed none of those files. The lists are now appended one item at a time, as are the base comparison's notes and report lines, the non-advisory verdicts read from osv-scanner's output, and the longest shared word in the branch-name spec convention, none of which is known to reach that length in a real run. Order and contents are the same: nothing changes for a run that completed before.
- When osv-scanner cannot reach its vulnerability database, the vulnerabilities gate now says so. The reason line under the gate reads `the gate exited 127, which it uses for "could not run". osv-scanner could not reach its vulnerability database (api.osv.dev), so nothing was checked by it.`, and `gate said:` quotes the failed request with its cause. Before, `gate said:` quoted the first line osv-scanner prints that is not known progress output, which with an `osv-scanner.toml` in the repository was `Loaded filter from: ...`, and otherwise the error line, cut at 160 characters before it reached the cause. This is read only from osv-scanner's own `Error during extraction: (extracting as vulnmatch/osvdev)` line for its batch query (`Post "https://api.osv.dev/v1/querybatch"`), and only when the cause, optionally after `proxyconnect tcp: `, is one that means no answer came back: connection refused, network is unreachable, an i/o timeout on the dial or the read, a connection reset by peer, a failed DNS lookup (no such host, server misbehaving, i/o timeout, no answer from DNS server, temporary failure in name resolution), context deadline exceeded, or an HTTP proxy that refused the CONNECT (Forbidden, Proxy Authentication Required, each optionally followed by the proxy's own note). A TLS failure, a `Get` of an advisory's details, a gate killed by a signal, and every other osv-scanner failure read as before. Wording only: the gate is still `gate-error` and could-not-run, the run still exits 2, and the finding, its fingerprint, the verdict token and the JSON and SARIF keys are unchanged. The two lines also reach the job log (`gate said:`) and the SARIF notification for the gate (both), so a consumer that matches that text sees the new wording.

## [1.4.0] - 2026-12-22

**A minor release: a short summary above the pull request comment and the
step summary.** `conductor run` is unchanged: no file under `src/` changed
since 1.3.1, so the text report, the SARIF log, the JSON output, the exit
codes, the verdict token and the Action's `verdict` output are byte for
byte what they were. The rest is documentation. No gate default moves: the
Action's defaults stay dep-guard 0.23.1, vault-guard 1.15.4 and intent-guard
1.13.1, and only the `conductor-version` default and its tag constant move,
to 1.4.0. It is a minor, not a patch, because the summary moves lines a
reader of the comment or the step summary may find by position.

Behaviour changes, stated plainly:

- What a reader sees first. The comment and the step summary now open with
  a heading that gives the verdict in words and the counts, then a table
  with one row per gate, what to do for each gate that blocked, and the
  limits of the run, all read from the report. Under it, the text both
  carried before follows unchanged, under the same `### Conductor report`
  heading on the comment.
- Where `conductor verdict:` now sits. On the comment the hidden marker
  comment is still the first line of the body and the `conductor verdict:
  <token>` line is still there, but it is no longer the fourth line (marker,
  `### Conductor report`, a blank line, the verdict). The summary comes
  between the marker and `### Conductor report`, so the verdict line is now
  two lines under that heading, and how far down the body that is depends
  on how long the summary is (line 31 for the blocked demo report in
  scripts/tests/fixtures/summary/demo-pr-8.txt). On the step summary
  `conductor verdict: <token>` used to be the first line the gates step
  wrote; it now follows the summary and one blank line. Anything that reads
  the first lines of either by position must look for the line instead.
- When no summary is shown. If any part of the report does not add up, for
  example a gate note or fact this version does not recognise, no summary
  is built and one line takes its place, `Summary not shown: <reason>, so
  only the full text below is given.`, with the reason in fixed words. The
  report underneath is still complete; only the short reading is missing.
  The verdict line then sits two lines under that line on the step summary,
  and on the comment it is the sixth line of the body. A report with no
  head block, such as the Action's own note that conductor could not run,
  gets nothing above it, and both surfaces read as they did in 1.3.1.
- A pull request can, in narrow cases, cause its own summary to be withheld:
  text it chooses, such as a file or directory name, or a proposed control
  change long enough to put the summary over its size limit, can make a
  line the summary does not accept. That costs the summary and nothing
  else: the verdict, the exit code and the full report are unchanged.
- A pull request that pins `conductor-version` to 1.3.1 or lower is now
  refused by the backward-pin rule on a pull-request run; remove the input
  or raise it to the default. The gate pins are refused below the same
  defaults as in 1.3.1.

On upgrade: an Action at v1.4.0 with `conductor-version` left at the default
or pinned forward needs nothing else. The pre-commit hook is unchanged from
1.2.3, so there is no need to re-run `conductor init --hook`. See
[Upgrading to v1.4.0](docs/upgrading.md#upgrading-to-v140).

Known limits:

- The summary reads the text report through closed lists of note codes and
  facts. A gate release that adds a new note code or fact withholds the
  summary, with the one line above, until conductor's lists know it. Tests
  in this repository read the pinned dep-guard and vault-guard for their
  codes, and the normalizers for their facts, so they fail first when a
  pinned gate moves to a version the lists do not cover.
- The comment was read on a live run (a draft pull request in a demo
  repository); the step summary page was not, and is checked only by the
  tests that run the gates step under bash.

### Changed

- The pull request comment and the step summary gained a short summary ABOVE the text they carried before, which follows unchanged. The summary is a heading with the verdict in words and the counts (`### Conductor: blocked, 2 blocking findings in 2 of 5 enforced gates`), the report's own lines about the run as a whole, each in its own words from a closed list (a pull request that changes the rules it is judged by, by proposing control changes or deleting the policy, listed first under its own title and named in the heading, so such a run never reads as a plain pass), a line naming the judged commit (and, on a pull request run that read its rules from the base, that commit), a table with one row per gate (gates that blocked or would block first, then gates that did not run or whose line it does not map, then gates that checked nothing, were skipped or disabled, or are not enforced, then gates that passed), what to do for each gate that blocked, and "Limits of this run": the notes that narrow a verdict, in their own words, plus one line when a gate gave less than a full answer. The report's verdict sentence is shown whole under the heading, never cut, and the heading says no more than it: `passed, nothing blocked` only for the plain sentence with every gate passed, no finding reported and nothing listed under Limits or above the table; otherwise it points to what is printed (`see the limits below`, `see the lines about this run below`, or both), `passed what ran` and how many gates ran for anything less than a plain pass, and on a blocked run the sentence's own counts. Findings that are reported and do not block are counted in the heading and in each gate's row (`1 reported, not blocking`, `2 blocking, 1 more reported`), and the rows must add up to the report's count line; a reported finding is named by its rule, with a file and a line only for the two secrets gates and only when certain, and reported dependencies, intent and vulnerabilities findings show the rule alone. A row says in fixed words what its result does not carry: `no registry lookups` (or `registry lookups not requested` when dep-guard makes no claim and conductor asked for none), a dependencies threshold that is not dep-guard's default, an unfrozen draft intent contract, an intent base that is the git index; a gate that could not run in the preview under the proposed rules gets a line above the table. Every line between the report's count line and its verdict sentence must be of a known shape; inside a gate section the shapes are a closed list (a blocking finding line, a reported finding line, a note line, the facts line, the threshold line, the renderer's other fixed lines, the output of a gate that did not run, and detail lines directly under a finding or the clearing steps, indented deeper than it), and every gate note is in one of two closed lists (listed under Limits, or left in the full report), or no summary is shown. A test reads the installed dep-guard and vault-guard at the pinned versions and fails when either can emit a code that is in neither list. Over ten Limits lines, every gate keeps one before any keeps a second, and the line about the rest names whose they are. The summary never says a run has no limits: with nothing to list there is no Limits block, and it always ends with "This is a short reading of the report below; the report is the record." A file and a line are shown only for the two secrets gates and only when certain, and a history finding is never paired with a working-tree one. A report with no head block, such as the Action's own could-not-run note, gets nothing above it. Everything in it is read from the report; when any part does not add up, no summary is shown and one line says so, with its reason in fixed words. On the comment the hidden marker is still the first line of the body, and the previous body follows under its `### Conductor report` heading, so its `conductor verdict: <token>` line is still there, two lines under that heading and no longer the body's fourth line; on the step summary `conductor verdict: <token>` now follows the summary instead of opening the page. Anything that matches on the first lines of the comment or the step summary should check. Nothing `conductor run` prints, exits with or writes changes: the text report, the SARIF log, the JSON output, the verdict token and the Action's `verdict` output are byte for byte what they were. Three new step outputs of the gates step (`judged-commit`, `judged-merge-of`, `judged-shallow-merge`) carry the checked-out commit, read from git and never from the event, to the comment step; they are not Action outputs. The summary script runs under a 30 second time limit (GNU coreutils timeout where the runner has it, otherwise a watcher that leaves no process behind), writing to a file mktemp makes under RUNNER_TEMP, removed on every path, so a child it leaves running cannot hold the step. Advisories osv-scanner.toml ignored are counted in the vulnerabilities row (`N suppressed by osv-scanner.toml`) and listed under Limits, every advisory id first and then the reasons as the file wrote them, cut and marked, so a passing run with ignored advisories points to the limits. Each gate's facts are read by their own keys in the order its normalizer writes them, and a test fails when a normalizer can write a run detail the summary does not know. A path with three spaces in it on a facts line no longer costs the summary unless it holds a fact key of its own gate after three spaces, and the existing-findings block and a refused run with no gate lines no longer cost it either; and NODE_BIN and ACTION_PATH, which the gates step now sets for it, are removed from conductor's environment.

- Documentation only: the gates-job recipes in README.md and docs/adopter-runbook.md set `package-manager-cache: false` on `actions/setup-node`. That input defaults to true, and setup-node then restores an npm cache into the job when the pull request's package.json names npm as its package manager; the gates job should take nothing the pull request picks before the gates run. Add the line to an existing workflow by hand; nothing in the Action or the package changes.
- Documentation only: the install step for gitleaks and osv-scanner in the README and the adopter runbook passes `--retry 3` to both curl downloads, so a 5xx or a timeout from the release host is retried before it fails the job. Once `gates` is a required check, a failed download blocks a merge. The checksums and everything else in the step are unchanged.
- Documentation only: the adopter runbook says, before step 1, that a run with no base reports the whole backlog and blocks on it, and that a pull request under `present-on-base: report` blocks only on what it introduces.
- Documentation only: the adopter runbook starts at its steps. The long passage on where the pre-commit hook finds conductor and the gates moves, unchanged, to a section at the end; in its place are three short notes on the two external tools, on test fixtures, and on the hook being optional. Step 6 gains how to leave a fixture folder out in dep-guard's and vault-guard's own config files. The policy-file page says its example sets `fail-on: high` where `conductor init` sets none.

## [1.3.1] - 2026-12-21

**A patch release that moves the three gate defaults and nothing else:
dep-guard 0.23.1, vault-guard 1.15.4 and intent-guard 1.13.1.** conductor
itself changes no behaviour and no output text. The gate defaults are on
their own clock under the stability policy, and a newer gate can change a
verdict in a patch. The `conductor-version` default and its tag constant
move to 1.3.1.

Behaviour changes, stated plainly:

- dep-guard 0.23.1 (from 0.23.0). Messages only: a scan that reads Python
  manifests with online checks off now says that only offline name checks
  ran and why, and a finding on an npm alias quotes the alias's dependency
  key only when it is shaped like an npm package name. No finding,
  severity, fingerprint, exit code, rule id or JSON field changes, so no
  baseline needs regenerating; a consumer that parses those messages sees
  new wording.
- vault-guard 1.15.4 (from 1.15.3) is a security fix (vault-guard issue
  304): a private key folded narrower than 40 columns and written as quoted
  string lines, behind a `#` or `//` comment leader, or with a trailing
  ` +` continuation, was declined as documentation and is now reported. So
  the secrets gate can newly block on such a key. It stops blocking
  nothing, and no exit status, JSON key or config key changes. Still
  missed, per its own CHANGELOG: among others a `//` comment leader with no
  space before the body and a key written out by `echo "..." >>` lines.
- intent-guard 1.13.1 (from 1.13.0). Nothing that blocked changes. A config
  file refused for unknown keys gets one message naming every unknown key
  (still exit 2), and a config file that sets
  `drift.hard_block_on_critical_constraints` gets one deprecation notice on
  stderr, once per file per run; the key never had an effect and is
  removed in 2.0.
- A pull request that pins `dep-guard-version` to 0.23.0,
  `vault-guard-version` to 1.15.3, `intent-guard-version` to 1.13.0, or
  `conductor-version` to 1.3.0 is now refused by the backward-pin rule on
  a pull-request run; remove the input or raise it to the default. The
  `TRUST_BASE_MIN_VERSION` floors stay dep-guard 0.10.1, vault-guard 1.9.1
  and intent-guard 1.8.1.

On upgrade: nothing is required. The pre-commit hook is unchanged from
1.2.3, so there is no need to re-run `conductor init --hook`. See
[Upgrading to v1.3.1](docs/upgrading.md#upgrading-to-v131).

## [1.3.0] - 2026-12-20

**A minor release: the text report says when the vulnerabilities gate's
coverage was partial, and when a family gate ran from `PATH` rather than
from the repository's own `node_modules/.bin` (issue 185).** It adds a rule
id (`conductor/path-fallback`, a SARIF notification), one head-block line
(`not-covered:`) printed after the count line, below every line an Action
of 1.2.3 or earlier reads, and a SARIF run property
(`properties.notCovered`), and removes or renames none; the stability
policy lets a minor add rule ids and notifications, so it is a minor, not a
patch. No exit code, blocking count, verdict token or gate line changes,
and an Action of 1.2.3 or earlier that installs this conductor reads the
report exactly as before. The rest is documentation: upgrading from 0.x to
1.x, chaining the hook, required checks by job name, and the flip order for
a required `gates` check. No gate default moves: the Action's defaults stay
dep-guard 0.23.0, vault-guard 1.15.3 and intent-guard 1.13.0, and only the
`conductor-version` default and its tag constant move, to 1.3.0. A pull
request that pins `conductor-version` to 1.2.3 or lower is now refused by
the backward-pin rule on a pull-request run; remove the input or raise it
to the default.

On upgrade: nothing is required. The pre-commit hook is unchanged from
1.2.3, so there is no need to re-run `conductor init --hook`. See
[Upgrading to v1.3.0](docs/upgrading.md#upgrading-to-v130).

### Added

- A note when a family gate ran from `PATH` because the repository's own
  `node_modules/.bin`, where conductor looks first, has no copy of it
  (issue 185; the adoption dry runs found an older global copy running
  with nothing but "on path" in the section header to say so). New
  notification `conductor/path-fallback`: one per gate in the SARIF log,
  a note line under the gate's section header in the text report, a
  sentence in the one-line report of a clean run, and a job log line,
  which alone prints the absolute path that ran, for example
  `conductor: note: dependencies (dep-guard 0.11.1) ran /usr/local/bin/dep-guard from PATH: it is not in node_modules/.bin/dep-guard, where conductor looks first.`
  Only outside a pull-request run, only for the three family gates, and
  only in a repository that has a `node_modules/.bin`. Reporting only:
  resolution, the exit code, the blocking count, the head block and every
  gate line are unchanged, and an Action of 1.2.3 or earlier reads the
  report exactly as before.

### Changed

- Documentation only. docs/upgrading.md gains four sections: upgrading
  from 0.x to 1.x (the version inputs and the backward-pin rule, vault-guard
  baselines, re-running `conductor init --hook` and `--force` for a 0.x hook
  whose manifest is gone, and what 1.0.0 changed for scripts reading
  `init --json`, the SARIF log and the text report); chaining conductor into
  an existing pre-commit hook (husky, a `.githooks` script, lint-staged),
  with what `conductor init --hook` does and does not do there; that a
  required check matches by job name; and `timeout-seconds` for a slow
  full-history secrets scan.

- Documentation only. README and docs/adopter-runbook.md: making the
  `gates` check required comes after the pull request that removes
  `advisory: true` is merged, never before, since an advisory run exits 0
  on a blocking finding and a required check would then enforce nothing.
  New README section "A skipped job passes a required check": GitHub
  reports a job skipped by a condition as Success, so a job-level `if:` that
  skips pull requests from forks (or a `needs:` on a failed job) lets them
  merge with no gate run. The recipes keep the job unconditional and named
  `gates`; a repository that will not run the gates on a fork's pull request
  gets a step that fails the job for one instead of skipping it.

- The text report now says when the vulnerabilities gate's coverage was
  partial. When osv-scanner was handed lockfiles but part of the
  repository's dependencies was not handed to it (a `pyproject.toml` with
  no lockfile, a requirements file that failed the pin check, an Android
  `build.gradle`), the gate's line read like a full run and only the
  `conductor/manifests-not-handed` and `conductor/requirements-not-scanned`
  notes lower down said otherwise. The report now prints one more line,
  directly AFTER its count line (`conductor run: N gate(s), M finding(s)`),
  naming the ecosystems the verdict does not cover, each with why, for
  example
  `not-covered: vulnerabilities (osv-scanner): Python (no lockfile), Gradle (no lockfile)`,
  and the same list under the gate's own section header. The gate's own
  line is unchanged, byte for byte. The Action's step summary and the pull
  request comment read the new line at that one position and show it under
  the gate rows; the job log line ends `; not covered: ` and the list; the
  one-line summary of a clean run gains
  `Not covered by vulnerabilities (osv-scanner): ...`; and the gate's SARIF
  run carries the list as `properties.notCovered`. The ecosystems are a
  closed set (JavaScript, Python, Go, Rust, Ruby, PHP, Maven, Gradle,
  Swift, CocoaPods, Elixir, Dart, Deno) and so are the reasons
  (`no lockfile`, `unreadable lockfile`, `requirements not pinned`). A
  manifest is covered when a handed lockfile of its own ecosystem is in its
  directory or an ancestor. Workflow files and Dockerfiles are not named;
  they stay in the note. Reporting only: no exit code, blocking count,
  verdict token or rule id changes. An Action of 1.2.3 or earlier that
  installs this conductor through `conductor-version` stops reading the
  report at the count line, so it ignores the new line and keeps every
  gate row, finding and next-step line it showed before (tested against the
  1.2.3 readers themselves).
- `conductor/manifests-not-handed` and the not-covered line take a
  requirements file by the same names the vulnerabilities gate hands over
  as one: an unpinned `dev-requirements.txt` is now named, and a
  `requirements2.txt`, which the gate never reads as a requirements file,
  no longer is.

## [1.2.3] - 2026-12-18

**A patch release with a security fix to the pre-commit hook (issue 269),
a hook fix for a path that holds a colon (issue 239), and all three gate
defaults moved: dep-guard 0.23.0, vault-guard 1.15.3 and intent-guard
1.13.0.** Before, the hook tested group write on the paths it puts on PATH
only once, at `conductor init --hook`; a directory made group-writable after
init was still used at every commit, so a member of that group could add a
program named like a gate beside node. The hook now applies at every commit
the group rule init applies: wheel or admin on macOS, the private gid init
recorded on Linux, and no group elsewhere. It adds no flag, policy-file
key, Action input, rule id or notification, and no exit code changes
meaning; the new output is one optional field in `conductor init --hook
--json`, `hookRuntime.privateGid`, which is not part of the surface the
stability policy lists, so it is a patch, as 1.2.1 and 1.2.2 were. The gate
defaults are on their own clock under that policy, and a newer gate can
change a verdict in a patch. The `conductor-version` default and its tag
constant move to 1.2.3.

Behaviour changes, stated plainly:

- A hook written by this release refuses, at every commit, a recorded path
  or a directory it puts on PATH that is writable by a group other than the
  ones init admits, and a recorded file that is writable by everyone or by
  such a group even with the sticky bit. It says so on stderr and looks
  conductor up on PATH, and blocks the commit with exit 1 when there is
  none. A hook written by 1.2.2 or earlier keeps its init-only group-write
  check until `conductor init --hook` is re-run.
- A checkout `node_modules/.bin` or a recorded install whose path holds a
  colon is not put on PATH. When the checkout has its own conductor there,
  the hook does not fall back to the recorded one; when no conductor is
  on PATH either, it blocks the commit with exit 1 and its last line names
  the colon. Move the checkout to a path with no colon.
- dep-guard 0.23.0 (from 0.22.1, so 0.22.2 too). A typosquat finding on a
  name no manifest declares says it arrived only through the lockfile, in
  its message and as `details.arrivedVia`, and names up to three parent
  packages from an npm lockfile (`details.lockfileParents`), each named
  only when it is shaped like an npm package name. With `--online` it
  carries `details.onlineWeeklyDownloads`. No severity is lowered, no
  verdict moves, no fingerprint input changed, so no baseline needs
  regenerating; a consumer that reads the finding message sees new
  sentences. 0.22.2 changed messages only: the hook `dep-guard init`
  writes no longer suggests `git commit --no-verify`. It stops blocking
  nothing.
- vault-guard 1.15.3 (from 1.15.2) is a security fix (vault-guard issue
  299): an EC private key written with explicit curve parameters and
  folded narrower than 40 columns was declined as documentation and is now
  reported. So the secrets gate can newly block on such a key. It stops
  blocking nothing, and no exit status, JSON key, config key or baseline
  format changes. Still missed: the same keys written as quoted or
  concatenated string lines, and a body folded under 14 columns with no
  END footer.
- intent-guard 1.13.0 (from 1.11.0, so 1.12.0 too). 1.12.0 can newly
  block: a contract with `allow_new_dependencies: false` now reports more
  dependency files (split requirements and constraints files, files under
  a `requirements/` directory, `package.yaml`, `package.json5`, `.npmrc`,
  `.pnpmfile.cjs`, `.yarnrc.yml`, and Deno's manifest and lockfile).
  1.13.0 STOPS blocking one thing: a strong constraint match whose source
  is `continue-rules` or `kiro-steering` is capped at advisory, as the
  other prose sources already were; no loader writes those sources into a
  contract, so only a contract that lists one by hand is affected, and
  re-recording it as `user-stated` or promoting it with `intent-guard
  correct --promote` keeps it blocking. A capped finding carries
  `advisory: true`; its message still starts with `advisory `, which is
  what conductor reads, so the umbrella's report is unchanged.
- A pull request that pins `dep-guard-version` to 0.22.1 or 0.22.2,
  `vault-guard-version` to 1.15.2, `intent-guard-version` to 1.11.0 or
  1.12.0, or `conductor-version` to 1.2.2 is now refused by the
  backward-pin rule on a pull-request run; remove the input or raise it to
  the default. The `TRUST_BASE_MIN_VERSION` floors stay dep-guard 0.10.1,
  vault-guard 1.9.1 and intent-guard 1.8.1.

On upgrade: to get the hook change, re-run `conductor init --hook` from the
main checkout of each repository that has one. An unedited hook written by
1.0.0, 1.1.0, 1.2.0, 1.2.1 or 1.2.2 is updated in place, and a hook
somebody edited is still refused. See
[Upgrading to v1.2.3](docs/upgrading.md#upgrading-to-v123).

- The pre-commit hook now re-checks group write at every commit (issue 269),
  with the same groups init admits: wheel or admin on Darwin, the Linux
  private gid recorded at init, and no group elsewhere. A PATH directory
  that becomes group-writable by a group that admits other accounts after
  init is no longer used. The sticky bit excuses a directory ancestor
  only: a recorded file that is group-writable is refused even with the
  sticky bit. Re-run `conductor init --hook` to get the new hook; an
  unedited 1.2.2 hook is recognised and updated in place.
  A recorded file that is writable by everyone is refused even with the
  sticky bit, where 1.2.2 accepted it. On Linux the hook reads the
  recorded gid only as a decimal with no leading zero; any other value
  admits no group, and init reads such a hook as edited.
- A checkout `node_modules/.bin` or recorded install whose path holds a
  colon is no longer put on PATH (issue 239), matching the node's directory
  and the command directory. The hook says so on stderr, and when no
  conductor is found its last line names the colon only if the checkout has
  a `node_modules/.bin`; a checkout with none gets the usual not-found
  advice.
- Output adopters may parse. `conductor init --hook --json` has one new
  field, `hookRuntime.privateGid`: the Linux private gid init proved, as a
  string of digits, or null. Three hook sentences on stderr changed or are
  new: the refusal of a recorded path now ends "or is writable by a group
  that admits other accounts"; "conductor: this checkout's
  node_modules/.bin holds a ':', so it is not put on PATH."; and
  "conductor: the install recorded at init, <path>, holds a ':', so it is
  not put on PATH.".
- `conductor init --hook` looks up the Linux private group at most once per
  run. Each lookup is three getent calls.

## [1.2.2] - 2026-12-16

**A patch release with a security fix to the pre-commit hook and to
`conductor init --hook` (issue 255), a vault-guard default moved to the
1.15.2 security fix, and three changes to report text (issues 262, 263 and
264).** Before, init recorded the node, the conductor entry point and the
checkout's `node_modules/.bin` with no owner or mode check, so a prefix
owned by the user or root and writable by a shared group passed at init and
at every commit, and the hook accepted a directory it puts on PATH that was
writable by everyone with the sticky bit, where another account could add a
program named like a gate beside node. Init now applies to those three
paths the owner and mode rule the command directory already had, and a
directory the hook puts on PATH (the node's own directory, the recorded
install, the command directory) is refused, at init and at every commit,
when it is writable by everyone, sticky bit or not. It adds no flag,
policy-file key, Action input, rule id or notification, and no exit code
changes meaning; the new output is two optional fields in `conductor init
--json`, `hookRuntime.binRefused` and `hookRuntime.binUnreadable`, which
are not part of the surface the stability policy lists, so it is a patch.
One gate default moves: vault-guard 1.15.2 (from 1.15.0); dep-guard 0.22.1
and intent-guard 1.11.0 stay, and the `conductor-version` default and its
tag constant move to 1.2.2.

Behaviour changes, stated plainly:

- If your node sits directly in a shared sticky directory such as `/tmp`,
  a hook written by this release does not use it: it says so on stderr and
  looks conductor up on PATH, and blocks the commit with exit 1 when there
  is none; `conductor init --hook` does not record it either. A node, entry
  or install that is, or sits under, a directory owned by another account,
  writable by everyone without the sticky bit, or writable by a group other
  than your private group (Linux) or wheel or admin (macOS), is no longer
  recorded: init records no runtime (or, for the install, leaves
  `bin` null), says which directory and why, and still exits 0. On a GitHub
  hosted runner, init run by the tool-cache node records no runtime.
- A pull request that pins `vault-guard-version` to 1.15.0 or 1.15.1 is now
  refused by the backward-pin rule; remove the input or raise it to 1.15.2.
  A pull request that pins `conductor-version` to 1.2.1 is refused the same
  way. vault-guard 1.15.2 can newly block a folded private key whose body
  spelled a placeholder marker; it stops blocking nothing.
- Text adopters may parse: a backtick in a `finding: BLOCKING` line (text
  report head block, job log, step summary, comment) prints as `'` instead
  of `\u0060` (issue 262); the `conductor/manifests-not-handed` note and
  the list at the end of `conductor/nothing-to-scan` name each file under
  its kind, with new wording (issue 263); and the pull request comment
  leaves the `control-changes:` pointer line out of the report it
  collapses, while the text report file keeps it (issue 264).

On upgrade: to get the hook change, re-run `conductor init --hook` from the
main checkout of each repository that has one. An unedited hook written by
1.0.0, 1.1.0, 1.2.0 or 1.2.1 is updated in place, and a hook somebody
edited is still refused. Until then an existing hook keeps the paths it
recorded and its own per-commit check: a 1.2.1 hook still accepts a sticky
directory writable by everyone on PATH, and the paths an earlier init
recorded were never judged for group write. Leave
the four `*-version` inputs unset, or raise an explicit pin to at least the
defaults. docs/upgrading.md has the table row. Also merged, and not part of
the published package: semver moved past GHSA-rfgr-cjwv-66j6 in the
lockfile (development only), the CodeQL action in this repository's own
workflow moved to 4.39.6, and the README and runbook `uses:` pins moved to
v1.2.1.

### Changed

- `conductor init --hook` now applies the owner and mode rule it already applied to the command directory to the node, the conductor entry point and the checkout's `node_modules/.bin` before it records them (issue 255): the resolved path and every directory above it must be owned by the user or root; the path itself, and the node's own directory, which the hook puts on PATH, must not be writable by everyone, sticky bit or not; a directory above those may be writable by everyone only with the sticky bit; and group write is accepted only on macOS for gid 0 (wheel) or gid 80 (admin) and on Linux for the user's private group as getent proves it (issue 247). That is the check the hook makes again at every commit (issue 242) plus group write, which the hook does not test, so a path init records is one the hook accepts at the next commit, all else equal, and a path the hook would refuse is no longer recorded. Before, those three paths were recorded with no owner or mode check, so a prefix owned by the user or root and writable by a shared group (a root:staff 2775 directory) passed at init and at every commit. A node or an entry that fails records no runtime (`hookRuntime.recorded: false`), and the reason, printed and in `--json`, names the path, the nearest directory on the way that failed (or the path itself), why, and what to do: `chmod go-w` on it and a re-run when the user owns it, with the caveat that a second run may name another directory and that a directory shared on purpose should not be changed, otherwise a node or conductor installed where only the user or root can write. A path whose owner and mode cannot be read is not recorded either, and the reason says so. The hook then finds conductor through `node_modules/.bin` and PATH, which is what the hook does at commit with a node or an entry it refuses; init still exits 0. A `node_modules/.bin` that fails is left out alone (`bin: null`), the node and the entry stay recorded, and `--json` carries an optional `hookRuntime.binRefused` (`dir`, `writable`, `cause`: `owner`, `world` or `group`, and `owner`: `you`, `root` or `other`), or `hookRuntime.binUnreadable` when its owner and mode could not be read; both are printed. On a GitHub hosted runner, whose tool cache keeps node under directories mode 0777 without the sticky bit, `conductor init --hook` run by that node now records no runtime and says why, rather than recording a node the hook refuses at every commit. The rule is not applied on Windows, where the hook skips its own check. Group write is still checked once, at init: a group made shared after init is not seen at commit.
- **Behaviour change in the pre-commit hook:** a directory the hook puts on PATH (the recorded node's own directory, the recorded install's `node_modules/.bin`, the command directory) is now refused at every commit when it is writable by everyone, even with the sticky bit (issue 255). Before, the hook accepted a sticky directory writable by everyone there, as it does above a path, and init recorded one: another account cannot replace node in such a directory, but can add a file beside it, and a gate (dep-guard, vault-guard, intent-guard) or any tool a gate runs by name was then found there. A second `find -prune` over those directories alone does the test, after the existing one. If your node sits directly in a shared sticky directory such as `/tmp`, a hook written by this release does not use it, says so on stderr, and looks conductor up on PATH, exiting 1 when there is none; `conductor init --hook` does not record it either. Directories above them keep the sticky exception, so `/tmp` above a recorded path is still fine. The refusal line now reads `... or is writable by everyone without the sticky bit (or at all, for a directory this hook puts on PATH)`. The hook text changes; an unedited hook written by 1.2.1 is recognised and updated in place by re-running `conductor init --hook`, and an existing hook keeps the paths it recorded until then. Not verified: which real installs fail the rule beyond those in the tests and the CI end-to-end job (an npm prefix under umask 0002 on Ubuntu, with the user's private group and with a shared one, and the runner's tool cache).
- The Action's `vault-guard-version` default and its `TAG_VAULT_GUARD_*`
  constants move to vault-guard 1.15.2 (from 1.15.0). No exit status, JSON
  key or config key changes in the gate. What an adopter who takes the
  default gets:
  - 1.15.2 is a security fix (vault-guard issue 293): a private key folded
    narrower than 40 columns whose base64 body happened to spell a
    placeholder marker such as `fake` or `example` was declined as
    documentation and not reported. A body that decodes to a complete
    private-key structure for its PEM label is now reported. So the secrets
    gate can newly block on such a key, including a real key with a marker
    written over part of it. It stops blocking nothing. Two misses remain
    and are not addressed by 1.15.2: an EC key with explicit curve
    parameters folded under 40 columns, and a body folded under 14 columns
    with no END footer.
  - 1.15.1 is wording only: the pre-commit hook no longer suggests
    `git commit --no-verify` when it blocks a commit, a plain `vault-guard
    scan` that fails no longer says a commit was blocked, and `vault-guard
    fix` no longer prints `All files clean!` after a path it could not find.
  - The baseline format is as in 1.15.0 (`vg-fp-v3` fingerprints,
    `vg-fd-v2` file digests), so no re-baseline is needed.
- A pull request that pins `vault-guard-version` to 1.15.0 or 1.15.1 is now
  refused by the backward-pin rule on a pull-request run; remove the input
  or raise it to 1.15.2 or later. The `TRUST_BASE_MIN_VERSION` floor for
  vault-guard stays 1.9.1.
- Documentation only: the README's "What the comment looks like" says the
  comment leaves out the `control-changes:` pointer line and that a finding
  line shows a backtick as an apostrophe; the README's platform list says
  that group write on a recorded path is judged once by `conductor init
  --hook`, not by the hook; docs/commands.md says how each field of a
  `finding: BLOCKING` line is escaped and capped; docs/adopter-runbook.md
  names 1.2.2 as the release whose hook and init refuse a node in a shared
  sticky directory, and says a hook written by 1.2.1 or earlier keeps
  using it until re-run; docs/limits.md says the files osv-scanner is not
  handed are named by kind.

### Fixed

- A backtick in a named-finding line now prints as a plain apostrophe
  instead of the six characters `\u0060` (issue 262). An osv-scanner
  advisory title that quotes code, such as ``Code Injection via
  `_.template` ``, read in the job log, the step summary and the lead of
  the pull request comment as `Code Injection via \u0060_.template\u0060`;
  it now reads `Code Injection via '_.template'`. The protection is
  unchanged: these lines still never hold a backtick, so a field still
  cannot close the code fence they are printed in, and an angle bracket and
  an ampersand are still `\uXXXX` escapes. The same applies to the one-line
  policy parse error of a refusal. The full report keeps the gate's own
  text. **Changes text adopters may parse:** a `conductor: finding:` job
  log line and a `finding: BLOCKING` line of the text report's head block
  carry `'` where they carried `\u0060`.
- The `conductor/manifests-not-handed` note, and the same list at the end
  of a `conductor/nothing-to-scan` note, now say what kind of file each one
  is and why it was not handed over (issue 263). It called every file a
  "dependency file", so a workflow read as a dependency file the scan
  missed. Before:
  `Tracked dependency files not handed to osv-scanner: .github/workflows/gates.yml, .github/workflows/security.yml.`
  After:
  `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`
  The kinds, in this order: manifests, whose dependencies it sees only
  through a lockfile; lockfiles in a format it cannot read; requirements
  files that failed the pin check; container files, which can name base
  images; workflow files, which can pin actions. The same files are listed
  as before, at most 12, and the rest counted (now `; and N more`). The
  note id is unchanged, and it is still a diagnostic that never counts
  toward the exit code. **Changes text adopters may parse:** the message of
  both notes, in the text report and in the SARIF notification of
  `conductor/nothing-to-scan`.
- The pull request comment no longer shows the line
  `control-changes: count at report line A; N proposed, ...; verdict at report line V`
  in the full report it collapses (issue 264). That line tells the
  Action's gates step where the control changes and the verdict are in the
  report file; it is not for a reviewer. It stays in the text report
  exactly where it was, and how the Action reads it is unchanged. The step
  summary never showed it. Only the one line the head block names is left
  out; a line of that shape anywhere else in the report is shown as written.
  **Changes text adopters may parse:** the comment body; the text report
  and the `--text-report` file are unchanged.

### Security

- Development-only dependency update: semver moves to 6.3.2 and 7.8.6 in the lockfile (GHSA-rfgr-cjwv-66j6, moderate). It is not a runtime dependency of the published package.

## [1.2.1] - 2026-12-14

**A patch release: fixes to the pre-commit hook and to `conductor init
--revert` (issues 247, 236 and 242), and documentation.** On Linux,
`conductor init --hook` records the command directory of an npm global
install made under Ubuntu's default umask 0002, which left a commit
reporting dep-guard and vault-guard `binary-missing` (issue 247); `conductor
init --revert` works again after `core.hooksPath` changed since init (issue
236); and the hook checks again, at every commit, each path init recorded
before it uses it (issue 242). It adds no flag, policy-file key, Action
input, rule id or notification, and no exit code changes meaning; the one
new field is an optional `hookRuntime.commandDirRefused` in `conductor init
--json`, which is not part of the surface the stability policy lists, so it
is a patch. No gate default moves: the Action's defaults stay dep-guard
0.22.1, vault-guard 1.15.0 and intent-guard 1.11.0, and only the
`conductor-version` default and its tag constant move, to 1.2.1.

On upgrade: to get the hook changes, re-run `conductor init --hook` from the
main checkout of each repository that has one; an unedited hook written by
1.0.0, 1.1.0 or 1.2.0 is updated in place, and a hook somebody edited is
still refused. A hook with the issue 242 check uses no recorded path that
fails it, so a commit that went through before can now be blocked: where a
directory on the way to a recorded path belongs to another account, or
`find` or `id` is found nowhere, the hook falls back to the conductor on
PATH, and an enforced gate found only in the recorded command directory is
reported `binary-missing` (the Fixed entry below says which cases). A path
can still change between the check and its use. Leave the four `*-version`
inputs unset, or raise an explicit pin to at least the defaults, since on a
pull request a pin below them is refused (a `conductor-version` of 1.2.0 now
is). docs/upgrading.md has the table row.

### Fixed

- On Linux, `conductor init --hook` now records the directory of the conductor command when it, or a directory above it, is group-writable only through the user's own private group (issue 247). This is the out-of-the-box result of an npm global install into a custom prefix in the home directory under Ubuntu's default login umask 0002, which left `hookRuntime.commandDir` null, so a commit from a shell whose PATH lacked that directory reported dep-guard and vault-guard `binary-missing` and exited 2. A group counts as private only when all of these hold: it is the user's primary gid from the user database, not gid 0; `getent group <gid>` gives exactly one line, named as the user, whose password field is `x`, `*`, `!` or empty, and whose member list is empty or only the user; `getent group` lists exactly one group with that gid, on the same terms; and `getent passwd` lists exactly one account with that primary gid, the user's own, matching both the user's name and uid, so any other line with that primary gid refuses, whatever its name, a second line for the same uid included. getent is run only on Linux and only when every entry refused without a private group is refused for group write alone, by a group whose gid is the user's primary gid and not 0 (the only gid a proof could admit), from `/usr/bin/getent` or `/bin/getent`, with no shell, `LC_ALL=C` as its whole environment, a time limit and an output limit; a missing getent, an error, a non-zero exit, a time-out, a carriage return, or any line that does not parse proves nothing, and group write is refused as in 1.2.0. Every other part of the rule is unchanged: owner the user or root, no world write without the sticky bit on an ancestor, gid 0 or gid 80 only on macOS, gid 0 on Linux refused. Not covered, by design or by limit: a directory service (sssd, LDAP) with enumeration turned off, or one that returns a partial enumeration and still exits 0, can hold another account with this primary group, or a member of it, that getent does not list, and that is not detected; a group password kept in gshadow, which init cannot read, is not seen (a password hash visible in the group line itself is refused); and membership is checked once, at init, like the rest of the rule, so a change root makes later is not. A group-writable directory whose group is shared, or whose private group cannot be proved (including on any user database getent cannot enumerate), is still not recorded.
- When the owner and mode rule refuses that directory only because it or a directory above it is writable by a group or by others, every directory on the way is owned by the user or root, and every other condition for recording it holds (it is outside every git working tree included), so that removing that write would get it recorded as far as init can tell, `conductor init --hook` now says so (issue 247): which directory was not recorded and which entry is writable. When the user owns every writable entry it gives two ways out, removing group and other write from the entry it names (`chmod go-w`) and re-running `conductor init --hook`, which names the next writable entry, if there is one, until none is left, or putting the directory on the PATH of the shell that makes the commit; when root owns one (for example `/usr/local/bin` as `root:staff` mode 2775), it names that entry, says root owns it, and gives only the PATH way out. Only the nearest such entry is named, so after it is fixed a second run may name another. `conductor init --json` carries the same as an optional `hookRuntime.commandDirRefused` with `dir`, `writable` and `owner` (`you` or `root`), present only in that case. A directory not recorded for any other reason (an entry owned by another user, inside a git working tree, not the command's own directory, no uid as on Windows) is still not reported.
- `conductor init --revert` works again after `core.hooksPath` changed since init, without reopening what 1.2.0 closed (issue 236). The hook init wrote in git's default hooks directory (`.git/hooks/pre-commit`, as when husky 9 later set `core.hooksPath` to `.husky/_`) is removed, never restored to, and only when all of these hold: no hook was adopted, this is not a linked worktree, `extensions.worktreeConfig` is not set, the `core.hooksPath` git uses comes from the repository's own config file or the global config file itself (not from an include, a worktree file, the system file, the command line or the environment), and git does not track what that path resolves to; the marker and digest rules still apply, so an edited hook still needs `--force` and a file without the marker is still left alone. Otherwise the entry is refused as before, and where it could be init's hook the refusal now prints, labelled for a POSIX sh and git 2.31 or later, a command that runs the revert once with `core.hooksPath` set to the former directory through the environment and changes no git config, for example `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0='hooks-a' conductor init --revert`. It is printed only when the directory is a working-tree directory outside every git directory and its name is only letters, digits, `_`, `.`, `/` and `-`, not starting with `-`; otherwise the same route is given in words. Neither is given for git's default hooks directory, which every checkout without a `core.hooksPath` of its own runs, nor for any directory in a linked worktree, with `extensions.worktreeConfig` set, or with `core.hooksPath` from anywhere but the repository config or a global config file itself: there the directory can be another checkout's live hooks, and the refusal says why and to check which checkouts run it (`git worktree list`, then `git config --show-scope --show-origin --get-all core.hooksPath` in each) before deleting anything by hand. With an adopted hook recorded no command is printed, and the guidance says to read `adopted.content` first, since the revert writes it into the hooks directory as an executable hook. Revert now ignores `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` and `GIT_INDEX_FILE` and finds the repository from the directory it runs in (with `GIT_DIR` pointing at a nested repository, a forged manifest could have that repository's hook removed); `GIT_CONFIG_COUNT` still applies. A manifest with no `adopted` field, or one that is neither null nor an object, or whose `files` is not a list, is refused as `manifest-unreadable` instead of crashing revert. Not closed, and stated in docs/INVARIANTS.md: the residual on an untracked forged manifest. Anyone who can write the untracked manifest can, with it, get conductor's own inactive hook in the default hooks directory removed, and an operator who runs the printed command on a forged manifest removes the marked `pre-commit` it names in a working-tree directory; such a manifest can already have adopted content restored as the active hook. Not verified: the printed command under fish or PowerShell (hence the POSIX sh label), and Git for Windows.
- The pre-commit hook now checks again, at every commit, each path `conductor init --hook` recorded that it is about to use: the node, the conductor entry point, the recorded install's `node_modules/.bin` and the command directory (issue 242). Before it changes PATH, one `id -u` and one `find` (the ones on PATH, else in `/usr/bin`, else in `/bin`) over every directory on the way to each path report any that is a symbolic link, is owned by someone other than the user running the hook or root, or is writable by everyone without the sticky bit. A path that fails is not used and the hook says which, on stderr: the install and the command directory are not put on PATH, nor is the node's directory, and a failed node or entry falls back to the conductor on PATH as a missing one does, with the same one-line refusal when there is none. A recorded path that is not there when the check runs is not used in that commit, even if it is there by the time it would be, and the nearest directory above it that is there is checked in its place, since that is where it could be made. When `id` or `find` is found and fails, no recorded path is used; when one of them is found nowhere, the hook says in one line that the recorded paths could not be checked and uses none of them either, falling back to the conductor on PATH. The entry and the install are not checked when the checkout's own `node_modules/.bin` would be used instead. Whether they are used is decided once, before the check, and the hook acts on that decision afterwards rather than asking again, so neither is used unchecked when the checkout's `node_modules/.bin` or its conductor appears or disappears during the check. This catches a recorded path whose owner changed, that became a symbolic link, or that became world-writable, such as a directory under `/tmp` removed and made again by another local user. It does not catch everything: group write is not checked at commit time, and the node, entry and install have no owner or mode rule at init at all, so a directory on the way that is owned by the user or root and writable by a shared group still passes (issue 255, open); a path that was there can still change between the check and its use; access control lists are not read. Where a directory on the way belongs to another account (multi-user Homebrew, root committing in a user's checkout, a second local user, an NFS home mapped to another uid), the recorded paths are not used, and an enforced gate found only in the command directory is reported `binary-missing`. The check is skipped under Git for Windows (`OSTYPE` or `MSYSTEM`). Its tests were run locally with BSD find on macOS, and the CI job runs them on ubuntu (GNU find, dash as `/bin/sh`); it is untested with busybox find (Alpine), under Git for Windows, and on a system with no `/usr/bin/find` (NixOS). Existing hooks get the check only after `conductor init --hook` is re-run: an unedited hook written by 1.0.0, 1.1.0 or 1.2.0 is updated in place, and an edited one is still refused.
- `conductor init` no longer says that pull requests report could-not-run until the policy file it wrote is merged. That was true only of a pull request into a branch other than the default branch; the Action reports the pull request that first adds `.guardrails.yaml` to the default branch as a proposal (exit 0, nothing enforced), as the README says. The note now says that nothing is enforced on a pull request until the file is merged, that the Action reports the first such pull request into the default branch as a proposal, and that one into any other branch is could-not-run. Wording only.
- The Action's npm floor error no longer names Node 20.13.0, which is below the `engines` floor (`node >=22`) in package.json. It now names 22.1.0 or later. The check itself, npm 10.5.2 or later, is unchanged. The README sentence about the message and the setup-node comment in the advisory recipe say the same.

### Changed

- Documentation only (PR 256, for the launch): the README gets a table of contents, a quick start with a setup-node step and `continue-on-error` on the SARIF upload only, a "Requirements and supported platforms" section, an "Inputs and outputs at a glance" table, and a paragraph on the `preview` input; docs/rule-ids.md lists every rule id in src/rule-ids.ts with what it means, when it is raised, whether it counts toward the exit code and what to do; docs/intent-at-a-pull-request.md gains "Writing and freezing a contract", checked against intent-guard 1.11.0; CONTRIBUTING.md states the Node version and the `GIT_CONFIG_GLOBAL=/dev/null` workaround for a global `core.hooksPath`. Each page marks what was not verified, among them Windows and WSL, the Action on macOS or Windows runners, CI systems other than GitHub Actions, and conductor or the gates on Node 20.
- Documentation only: docs/commands.md lists every case in which `conductor run` exits 2, taken from the code: an enforced gate that could not run, by reason; a refused trust base; a usage error; a run that could not be set up (no or unparseable policy, not a git repository, the pinned git or the temporary directory inside the repository on a trust-base run); a report file that could not be written; and any other error inside conductor. Before, it named only four of the gate reasons.
- Development only: the TypeScript devDependency moves to 6.0.3, and tsconfig.base.json now names `"types": ["node"]`, since TypeScript 6 no longer includes @types/node by default.

## [1.2.0] - 2026-12-12

**A minor release: a run that scanned nothing says so instead of reading as
a clean pass, and a blocked run ends with one `next-step:` line per gate
that blocked, saying where the full report is and where a reviewed finding
is recorded.** It adds a rule id (`conductor/nothing-scanned`, a SARIF
notification), two head-block lines appended after every line an Action of
1.1.0 reads, a `hookRuntime.commandDir` field in `conductor init --json` and
an optional `adopted.mode` in the init manifest, and removes or renames
none; the stability policy lets a minor add rule ids and notifications, so
it is a minor, not a patch. No exit code changes. Two things a script can
see differ on `conductor run --staged` with nothing staged: where it printed
`conductor: clean, nothing blocked` it now says nothing was scanned (one
line from the hook, the full report under `--verbose`), and when every gate
that ran checked nothing the verdict token is `nothing-checked`, already in
the closed set, where it was `pass`. The
security fix in this release is to `conductor init --revert`, which no longer
acts on a manifest it should not trust (Security, below). The pre-commit hook
also finds gates in an npm-style global bin directory that is not on the
committing shell's PATH (issue 229). The rest is `--help` examples, guidance
text and tests. No gate default moves: the Action's defaults stay dep-guard
0.22.1, vault-guard 1.15.0 and intent-guard 1.11.0, and only the
`conductor-version` default and its tag constant move, to 1.2.0.

On upgrade: to get the hook change, re-run `conductor init --hook` from the
main checkout of each repository that has one; an unedited hook written by
1.0.0 or 1.1.0 is updated in place, and a hook somebody edited is still
refused. Leave the four `*-version` inputs unset, or raise an explicit pin
to at least the defaults, since on a pull request a pin below them is
refused (a `conductor-version` of 1.1.0 now is). Coming from 1.0.0, the
1.1.0 entry below applies too; one re-run of `conductor init --hook` picks
up both. docs/upgrading.md has the table row.

### Added

- **A blocked run says what to do next.** Before, a blocked run listed its findings and stopped. On a run that exits 1 (or would have, under `--advisory`) the head block of the text report now ends with one line per gate that blocked: `next-step: <role> (<product>) blocked. Full report: add --gate <role> --verbose to the same command. Where to record a reviewed finding: <address>`. The address is `docs/adopter-runbook.md#record-reviewed-findings`, an explicit anchor above section 6 of the adopter runbook (so renumbering the section does not break it), which says for each gate where a reviewed finding is recorded and links that gate's own documentation. The Action writes its own line per gate to the job summary under the named findings, as text, naming the SARIF log (and, on a pull request event, the pull request comment) as where the full report is instead of CLI flags a workflow cannot add, and only for a report line of that closed shape, on a run whose token says it blocked, for a gate whose own line says it ran, enforced, and blocked (more than 0 blocking, below a findings line that names blocking findings, or a non-zero exit with 0 blocking, for a gate that blocked by its exit status alone), once per gate; a line it does not write does not stop it reading the next. They are the last lines of the head block but for the `nothing-scanned:` lines, under the pointer line, so an Action older than them (checked against v1.1.0) reading a newer report loses nothing it showed before, and the pull request comment leads with the same lines as before and carries these in the full report (the comment poster passes over them to read a `nothing-scanned:` line under them). One exception: in a report long enough to be cut to fit a comment, the lines take up room in the full report, so the cut comes earlier and can drop the closing verdict sentence from a comment that kept it before; the verdict token and the gate lines still lead the comment. A gate that is not enforced and a run that could not run have none. **No exit code changes**, and no finding, count or verdict sentence changes: the lines are computed after all of them.
- `conductor run --help` and `conductor init --help` end with an "Examples:" section: five invocations for `run` (a plain run, the staged commit-stage run the hook makes, a pull-request run with `--base` and `--trust-base`, SARIF to a file, `--advisory`) and four for `init` (`--dry-run`, `--hook`, `--json`, `--revert`). docs/commands.md carries the same examples under each command. Help text only: no flag, behaviour, exit code or report text changes.

### Changed

- **A run that scanned nothing says so, instead of reading as a clean pass.** When dep-guard or vault-guard exits clean with no finding and examined nothing, the gate now carries a `conductor/nothing-scanned` note saying why: on `run --staged` with nothing staged (git reports no staged change) each of the two gates was handed an empty staged set, and whenever vault-guard's own output says it scanned 0 files the note says that. Before, `conductor run --staged` with nothing staged printed `conductor: clean, nothing blocked` and the token `pass`, the same as a run that scanned a staged change. Now, when nothing is staged and nothing else is to be said, a run without `--verbose`, such as the hook's on `git commit --amend` or `--allow-empty`, prints one line instead, `conductor: nothing staged, so nothing was scanned. N gate(s) ran: ... Exit 0. Re-run with --verbose for the full report.`; every other such run prints the full report, as do `--verbose` and the `--text-report` copy whatever the run. The full report's head block ends with `nothing-scanned: nothing is staged, so N gate(s) run on the staged set had nothing to scan` or `nothing-scanned: N gate(s) reported 0 files scanned`, a fixed line the Action copies to the job summary and the pull request comment shows with the other run-level lines above the gate rows; the gate's line ends `, checked nothing`; the verdict sentence names the gate; the job log line says `ok, nothing scanned`; and the SARIF log carries the note as a notification with `reason` `staged-set-empty` or `zero-files-reported`. The verdict token is `nothing-checked` when every gate that ran checked nothing (it was `pass`), and stays `pass` when another gate did check something. **No exit code changes** (the run still exits 0), nothing new counts toward the exit code, and no gate's findings change. vault-guard's own count outranks the index, so a count above 0 is never called nothing; dep-guard with a deny list is never called nothing either, since it judges the list against every declared dependency on every run, an empty staged set included, and says a list applied in its own output (`run.deny`); the note is not raised for a gate that blocked or found something, for the intent gate or the two external tools, or when git cannot say what is staged. A hook or script that greps a `--staged` run's output for `clean, nothing blocked`, or a workflow that treats only `pass` as clean, sees the difference on such a run, which is the point. git is asked with `--ignore-submodules=none`, so a staged submodule bump counts as staged even when a committed `.gitmodules` says `ignore = all`, and the index it reads is the one the commit is made from (`GIT_INDEX_FILE`, as `git commit -a` sets it).
- **Where the nothing-scanned line sits, and why: an older Action reading a newer report.** The line is the LAST line of the report's head block: after the gate rows, after the named findings, and after the `control-changes:` pointer line on a run that read its rules from a trust base, and after the `next-step:` lines of a blocked run (where one gate blocked and another checked nothing), directly above the `conductor run: N gate(s), M finding(s)` line. A workflow can pin the Action at 1.1.0 or earlier and still install this conductor, and that Action's two readers (the gates step and the comment poster) stop at the first head-block line they do not know. Placed directly under the verdict token they lost the gate rows and the findings from the step summary and posted the comment as one block; placed before the pointer, the summary said the control changes could not be read. Last, they read everything they read before and leave the line in the full report. The Action in this release reads it only there, and only when the count line is directly under it, so the same sentence placed anywhere else in a report is never copied. Both v1.1.0 readers are kept unchanged under `tests/fixtures/action-v1.1.0/` and fed real reports by tests/nothing-scanned.test.ts.
- Tests only, no behaviour change (issue 230): three pre-commit hook tests in tests/init.test.ts now assert what their titles say. The test that commits through the pair the real CLI recorded expects exit 0 and the verdict line saying no gate is enabled, rather than accepting 0 or 2; the test for a git directory inside the working tree under another name requires its `git add` to stage exactly that hook, holding no recorded path; and the test for a recorded node whose directory holds a colon gets its 127 from a checkout shim that needs node on PATH, beside a control run with a colon-free directory that exits 0, rather than from an interpreter that is not installed.
- Tests only, no behaviour change: an end-to-end regression test for the 2026-12-08 audit finding M1 (a pull request hiding its own control changes from the step summary). tests/control-changes-end-to-end.test.ts builds a real git repository whose pull-request commit adds `.vault-guard.json` and `.dep-guard.json` and a package.json dependency whose name carries line breaks, a count line saying 0 and the preview header, runs the built CLI through the Action's own gates step with stand-in gates, and requires the step summary and the pull request comment to show 2 control changes and both proposed lines. The existing test in tests/action.test.ts renders a run built in memory; this one adds the path through package.json, a gate process and the `--text-report` file.

### Security

- `conductor init --revert` no longer acts on a manifest it should not trust. Before, containment to the repository root was the only check, and the git directory is inside the root: a manifest committed to a repository could make a revert in a clone of it write an executable git hook or delete a file of git's own. It now refuses, changing nothing and exiting 2, when the manifest is not exactly `.guardrails/manifest.json` (a case variant or a link, `manifest-not-at-its-path`), when git tracks it under any case (`manifest-tracked`), when it names a path inside the git directory, the common git directory, the hooks directory or a `.git` file (`manifest-path-in-git-directory`), when a hook entry or the adopted hook is not at a hook path init computes for the repository (`manifest-hook-path-not-hook`, `manifest-adopted-path-not-hook`), and when any other entry names that hook path (`manifest-entry-at-hook-path`). A hook at the recorded path without the marker init writes, such as one another tool wrote over init's since, is never removed, with or without `--force`: revert leaves it alone, says so, and removes the rest. An adopted hook is restored only to the computed hook path and never over a file already there (`adopted-restore-blocked`); the manifest is then kept with the adopted content and the recorded hook entry, so moving that file aside and running `--revert` again restores it. A `--dry-run` revert reports the same refusals. Recorded paths are now resolved against the repository root rather than the directory revert was run from.
- `conductor init --revert` no longer removes a link inside the git directory or the hooks directory that points into the working tree. An untracked manifest entry naming such a link (for example a `.git/hooks/post-commit` linked to a tracked `scripts/post-commit`) was judged only by where the link points, passed as a working-tree file, and the link was removed without `--force`. Each entry is now also judged by where it sits, and is refused as `manifest-path-in-git-directory`, named by where it sits, with its parent directory resolved. The refusal for a hook entry at a path init does not compute (`manifest-hook-path-not-hook`) now also says that `core.hooksPath` may have changed since init, and to set it back and re-run.

### Fixed

- `conductor init --revert` guidance for `manifest-hook-path-not-hook` no longer tells you to delete by hand a file init could not have written. Before, a hand-edited manifest whose hook entry named a tracked `githooks/pre-commit`, a nested repository's `sub/.git/hooks/pre-commit` or a link `.git/hooks/keep-link` was refused correctly, but the guidance advised checking that file and deleting it. Deleting the recorded file by hand is now offered only when it is a regular, untracked file named `pre-commit`, not a link and not inside another repository or git directory; for any other file the guidance says the entry does not name a hook init could have written, to leave the file alone, and to repair or delete the manifest. A hook init wrote under husky that was committed since is therefore no longer offered for deletion either. With an adopted hook recorded, both `manifest-hook-path-not-hook` and `manifest-adopted-path-not-hook` now lead with setting `core.hooksPath` back and re-running `--revert`, and end by saying to copy the hook out of `adopted.content` first, then repair or delete the manifest. Guidance only: what is refused and what is removed are unchanged.
- `conductor init --revert` restores an adopted hook with the permission bits it had when `conductor init --hook --adopt` replaced it, made executable and never world-writable, rather than always 0755: a 0775 hook made under umask 0002 now keeps group write. init records them in the manifest as an optional `adopted.mode`; a manifest written without it restores 0755 as before.
- When `conductor init --revert` refuses a hook entry as `manifest-hook-path-not-hook`, the guidance now names the hook path init computes now, says that `core.hooksPath` or the husky setup may have changed since init, and gives the way out: set it back to where init wrote the hook and re-run `--revert`. When the manifest records no adopted hook it also offers checking that the recorded file is the hook init wrote and deleting it and `.guardrails/manifest.json` by hand, and says `.guardrails.yaml` is then left behind to remove too. When it records an adopted hook it does not offer that, since the manifest holds the only copy of the adopted hook, and says so; the `manifest-adopted-path-not-hook` guidance says the same before it sends you to repair or delete the manifest by hand. Guidance only: the entry is still refused, with or without `--force`, and nothing is removed (refs issue 236, not fixed). The `manifest-path-outside-repository` guidance no longer calls the manifest a committed file (revert refuses a tracked one), and for an entry that is a link outside the repository pointing inside it, says the entry sits outside rather than resolves outside.
- `conductor init --revert` refuses, as `manifest-path-outside-repository`, a manifest entry that is itself a link outside the repository pointing at a file inside it. Before, the check followed the link, found the target inside, and revert removed the link. The manifest had to be untracked and written by someone who could already write in the checkout.
- `conductor init --hook` no longer takes a broken `.git` file whose `gitdir:` path contains git's own "not a git repository (or any of the parent directories)" text, on the same line or a line of its own, as proof that the command directory is outside every working tree; such a directory is not recorded. Only a stderr that is exactly git's message, ending in `.git`, now counts as outside.
- `conductor init --revert` refuses, as `manifest-hook-path-not-hook`, a hook entry that is a different link in the hooks directory pointing at init's own hook (for example `.git/hooks/keep-link` to `pre-commit`). Before, the entry passed because it resolved to the hook, and revert removed the link, reported success and left the hook installed. A hook entry must now also sit where an own hook sits, the rule other entries already had.
- A `--dry-run` revert no longer predicts restoring an adopted hook that the real run reports as `adopted-restore-blocked`: a recorded entry frees the restore path only when it sits there, not when it is a link elsewhere pointing at it. And with `core.hooksPath` at `.guardrails`, a dry run now predicts removing the then-empty `.guardrails` directory, as the real run does, rather than keeping it.
- `conductor init --revert` reports `adopted-restore-blocked` in both dry-run and real runs when a directory occupies the hook path, and keeps the adopted content for a retry (issue 238).
- The pre-commit hook `conductor init --hook` writes now finds gates installed by an npm-style global install, whose bin directory holds links to the packages (a custom npm prefix, or Homebrew's node as Homebrew documents its layout, not tested on a real Homebrew prefix), when that directory is separate from node and is not on the PATH of the shell making the commit (issue 229). Before, conductor started through the recorded node and entry, but dep-guard and vault-guard were `binary-missing` and the commit was blocked with exit 2. init records the directory of the conductor command that ran it, resolved through its links, only when that command resolves to the recorded entry from another directory; when that directory is outside every git working tree (this repository, its `node_modules`, a superproject or any other checkout; so a home directory that is itself a git working tree records nothing) and is not the recorded `bin`; and when nobody but root or, on macOS, an admin (who can already become root) can add a file to it or swap it. That means the directory and every ancestor are owned by the current user or root; the directory is never world-writable (so `/tmp` itself is never recorded), and an ancestor is world-writable only with the sticky bit (as `/tmp` is); and group write is accepted only on macOS for gid 0 or gid 80 (admin). Any other group-writable directory or ancestor is not recorded: gid 0 on Linux, the user's own group, or an npm prefix made under umask 002 on Linux. The hook appends it to PATH last, with no empty entry when PATH is empty, after the PATH it was given and the recorded node's directory, so it shadows nothing of the same name found earlier; a gate with two candidate names (intent-guard, then intent-guard-check) is looked up name by name across all of PATH, so the first name found in this directory wins over the second name found earlier. `conductor init --json` reports it as `hookRuntime.commandDir`. An enforced gate found nowhere is still `binary-missing` and the commit is still blocked with exit 2; an unenforced one is reported and does not block. A hook 1.1.0 wrote, with or without a recorded runtime, is recognised as an unedited older conductor hook and updated in place by re-running `conductor init --hook`; an edited one is still refused, including one whose recorded line is unquoted, relative or spans lines. Not fixed: pnpm and volta global installs are still reported `binary-missing`, with exit 2 and the commit blocked when the gate is enforced, from a shell whose PATH lacks their bin directory, for two different reasons, both seen on real installs on Linux (pnpm 9.15.9 and 10.28.0, volta 2.0.2): a pnpm shim starts node with the entry file itself as `argv[1]`, so there is no separate directory to record, and volta gives each package its own bin directory, so the one recorded holds only conductor and not the gates; put that directory on the shell's PATH or make the gates devDependencies.

## [1.1.0] - 2026-12-10

**A minor release: the pre-commit hook runs the node and the conductor that
`conductor init --hook` recorded (issue 215), and `conductor init --json`
gains a `hookRuntime` result field.** It adds behaviour and a field and
removes none, so it is a minor, not a patch. The rest is documentation from
the 2026-12-09 audits (adopter guidance, the stability policy, an
undocumented input, flag and rule ids). No gate default moves: the Action's
defaults stay dep-guard 0.22.1, vault-guard 1.15.0 and intent-guard 1.11.0,
and only the `conductor-version` default and its tag constant move, to 1.1.0.

On upgrade: to get the new hook, re-run `conductor init --hook` from the main
checkout (not a linked worktree) of each repository that has one. A hook
written by 1.0.0 keeps working unchanged until you do, and re-running over an
unedited 1.0.0 hook updates it; a hook somebody edited is still refused. Leave
the four `*-version` inputs unset, or raise an explicit pin to at least the
defaults, since on a pull request a pin below them is refused (a
`conductor-version` of 1.0.0 now is). docs/upgrading.md has the table row.

### Added

- The pre-commit hook `conductor init --hook` writes under `.git/hooks` records the node and the conductor that ran init, and runs that pair when the checkout has no conductor of its own, so starting conductor no longer depends on the PATH of the shell making the commit: an agent shell with no version manager loaded, a stale node first on PATH, and a fresh `git worktree` with no `node_modules` all reach it (issue 215). The gates are still looked up the way they were: in `node_modules/.bin`, on the PATH the hook was given, and now last in the recorded node's own directory. So such a shell commits through when the gates are installed beside that node (npm's default global install, nvm) or in `node_modules`; gates in a separate global directory that is not on that shell's PATH (`pnpm add -g`, volta, a custom npm prefix) are reported `binary-missing`, exit 2, and the commit is blocked until that directory is on PATH or the gates are devDependencies. Both paths are resolved through their symbolic links, and the resolved path is the one checked and the one recorded; the entry is the conductor CLI module itself. A path inside the working tree is recorded only under `node_modules`. A hook file that git could track or that shares its contents with one (husky's `.husky/pre-commit`, a `core.hooksPath` in the working tree, a `.git/hooks` or hook file linked into the working tree, a git directory in the working tree under a name other than `.git`, or a hook file with more than one hard link) records nothing, and init says why. Paths are compared in the file system's own case, so a case-variant spelling on macOS cannot pass for one outside the working tree. Re-run `conductor init --hook` to pick this up, and again after moving node or reinstalling conductor somewhere else.
- The order the hook resolves in, first match wins: the checkout's own `node_modules/.bin/conductor` (a repository's pinned devDependency, as in 1.0.0); else the recorded pair; else `conductor` on PATH. PATH itself is the checkout's `node_modules/.bin`, or, only when the checkout has none, the recorded install's `node_modules/.bin`; then the PATH the hook was given; then, last, the recorded node's own directory, so a `#!/usr/bin/env node` shim finds a node when PATH has none without shadowing anything 1.0.0 found first. A recorded node that is gone or not executable, or a recorded conductor that is gone, falls back to PATH and says which.
- `conductor init --json` carries `hookRuntime` when a hook is written or planned: what the hook records, or why it records nothing. A refused hook carries no `hookRuntime`.
- `conductor init --hook` from a linked worktree (`git worktree add`) with no `core.hooksPath` is refused, with the policy file still written and one sentence saying to run it from the main checkout, whose hook every worktree runs. Before, it planned a hook under the worktree's own git directory, which git never runs. Run it from the main checkout and every worktree, fresh ones included, uses that hook. A linked worktree whose `core.hooksPath` is inside it is written to as before.

### Changed

- Documentation only, from what adopting teams asked (no behaviour change). docs/upgrading.md: going back to a 0.x release (move the action ref, drop or lower the `*-version` inputs in the same pull request; a baseline regenerated at vault-guard 1.14.0 or later does not go back), and what to do when a package manager's minimum release age holds back a new gate version (wait, no exclusion for the guardrail packages, the action ref moves first, a devDependency on a gate that differs from the pin is `version-skew`). docs/adopter-runbook.md: what a red result looks like under `advisory: true` (check green, `advisory-blocked (N)` in the summary and comment, `could-not-run` still red), and not committing test fixtures shaped like a real key or token.
- The README recipes and the adopter runbook pin the Action at v1.0.0 by commit (f84527160ff9ae193dc8225893ce5fb4f1ff0e40).
- A hook that cannot run now ends with one sentence saying the commit was not checked, why, and the fix, naming the path it searched or the recorded path that is gone (issue 215). Exit statuses are unchanged: 1 when no conductor was found, 126 and 127 passed through.
- `conductor init --hook` says when `core.hooksPath` names a directory that does not exist, so git runs no pre-commit hook at all: in the refusal for one outside the repository, and beside the write for one inside it (issue 215).
- Re-running `conductor init --hook` with the manifest gone (`git clean -fdx` removes `.guardrails/`) updates an unedited hook instead of refusing it as edited: one this version wrote with a different recorded node, or the body 1.0.0 wrote byte for byte. A hook somebody edited is still refused.
- A `core.hooksPath`, or a recorded path, whose name merely starts with two dots (`..hooks`) is inside the repository, not outside it.
- Documentation only, from the 2026-12-09 docs audit (no behaviour change). README: the note on a registry that does not serve `/-/npm/v1/keys` no longer advises pinning the Action to v0.4.0, a release that predates the signature audit; it says the fix is a registry that serves the keys, and that no input turns the audit off. The `working-directory` input is described. docs/commands.md: `conductor init --json`, and the diagnostics `conductor/requirements-direct-only`, `conductor/requirements-not-pinned`, `conductor/option-overridden`, `conductor/lockfile-no-longer-scanned` and `conductor/base-comparison-unavailable`. docs/pull-request-trust-boundary.md: the `conductor/base-moved` and `conductor/trust-base-refused` notifications. docs/adopter-runbook.md: the run-cost measurements are marked as not remeasured on 1.0.
- Added docs/release/stability-policy.md, which writes down what a version of conductor promises (the public surface, how gate defaults move, the pin refusal, support), and linked it from the README.

## [1.0.0] - 2026-12-08

**The first 1.x release.** The version moves from 0.19.2 to 1.0.0. This
repository has written down no compatibility policy beyond what this file's
header says: the action tag and the npm package version are two numbers, as
in the guard repositories, and SECURITY.md supports the latest published
minor only. 1.0.0 adds no promise to that; it is the release after the
pre-1.0 audit of 2026-12-08, and the changes below are what it ships. On a
pull request the Action now refuses any `conductor-version` pin in 0.x, since
every one of them is below 1.0.0.

The Action's default gates move to dep-guard 0.22.1 (from 0.21.0),
vault-guard 1.15.0 (from 1.13.6) and intent-guard 1.11.0 (from 1.10.6);
gitleaks and osv-scanner are still installed by the adopter, not by the
Action. Each gate release can newly block or change a run that passed:
dep-guard 0.22.0 reports a newly added npm name that is one swapped or
doubled character from one of the 500 most downloaded names at medium, which
the default threshold blocks, and 0.22.1 withholds from `online: true`
lookups a Python project name the repository declares in `setup.cfg` or
`setup.py`, which on a pull request makes a name only the head declares
could-not-run. vault-guard 1.14.0 and 1.15.0 replace the content fingerprint
(`vg-fp-v3`) and the marker-only `file_digest` (`vg-fd-v2`) that a baseline
holds with slow scrypt digests; conductor's SARIF carries vault-guard's
positional fingerprint, which does not change. intent-guard 1.11.0 makes
`allow_new_dependencies: false` report more manifest and lockfile names, so
a contract with it can newly soft-block. Each gate's own CHANGELOG has the
detail.

The security fix in this release is to the Action's step summary: a pull
request could forge or drop the control-change lines it showed, and write
lines of its own into the text report (Security, below). The fix needs both
halves, this Action and this conductor; at 1.0.0 the Action's
`conductor-version` default and the constant its pull-request backward-pin
rule measures that input against are both 1.0.0.

On upgrade: leave the four `*-version` inputs unset, or raise an explicit
pin to at least the defaults above, since on a pull request a pin below
them is refused. Do not regenerate a vault-guard baseline (`vault-guard
baseline --write`) until every runner that reads it is on vault-guard
1.15.0, which this release gives the Action, and which any hook, laptop or
separate vault-guard workflow needs on its own: a 1.14.x scanner cannot
match the new file digests, and an older one neither new form, so those
findings come back there. vault-guard 1.15.0 still matches a baseline in the
old forms and says it is outdated. A script that reads the text report on a
pull-request run will see one new `control-changes:` line at the end of the
head block. Two entries below also change what a script reads: the SARIF
run list (a gate that ran and failed now has its own run, issue 104), and
`conductor init --hook`, which now writes the policy file when it refuses
the hook and still exits 2 (issue 206). docs/upgrading.md has the table row
and the baseline note.

### Added

- docs/limits.md: what each gate does not catch, and what failing closed costs, linked from the README.
- docs/adopter-runbook.md: one page an adopter follows from advisory to required (issue 196), linked from the README. One workflow in advisory mode and what each trigger runs (pull requests at stage `ci`, pushes to main at stage `push`, a daily scheduled run with no base), what `fetch-depth: 0` and each permission are for, every could-not-run reason with what to do, where a reviewed finding is recorded in each gate's own file, and a checklist to go through before making the check required. Documentation only: no behaviour changes.
- docs/adopter-runbook.md answers what six adopting teams asked (issue 214). A section for a repository that already runs gitleaks, osv-scanner or vault-guard on its own: which root config files carry over unchanged, running both while conductor is advisory, retiring the old workflow in the change that makes conductor required, and what conductor does not replace. What a run costs, as adopters measured it (24 to 38 and 30 to 60 seconds for the advisory job on a pull request; a few to about ten seconds for a secrets-gate hook on a commit), and what the stage split keeps out of the hook. Which could-not-run reasons can be the runner or a service, the one thing the Action retries (the registry signature audit, once), that no input turns could-not-run into a pass, and that re-running the job is the retry. CI-only as a complete path, what `conductor init --hook` prints when a hook it did not write exists, a first-screen line for a hook that cannot find conductor or node, and that the check can be required while the intent gate has `enforce: false`. It also corrects one sentence: on a pull request, a gate with `enforce: false` that conductor refused before it judged anything still exits 2.
- The text report says how to clear a blocking vulnerability that lists a fix (issue 205). Once under the vulnerabilities gate's findings: raise the package in your own manifest; or, when another package brings it in, upgrade that package or pin the fixed version with the override field of the package manager that wrote the lockfile (npm, pnpm, yarn and bun are named; any other lockfile gets "your package manager's own override mechanism"); or an `[[IgnoredVulns]]` entry in `osv-scanner.toml`, with what that costs. osv-scanner's report does not say whether a package is direct or transitive, or what brings it in, and conductor resolves no dependency graph, so the lines give both routes, say which fact is missing, and name the command that shows it. Words only: no count, SARIF field or exit code changes.

### Security

- **A pull request could change what the Action's step summary said it proposed, and write lines of its own into the text report (pre-1.0 audit, 2026-12-08, M1).** Text a pull request chooses reaches the report: a dependency name, an allow value quoted in a gate's proposal line, a file name in a finding's message. A line break in it started a new report line, and the Action built the summary's control-changes block by looking through the whole report for a count line, `proposed` lines and the preview header. So a pull request could make the summary say `0 control change(s)` and drop the real `proposed` lines, or stop the summary before them, and could put a second `verdict:` line and a preview header into the report body, on a run with no finding at all. What it could not do: change the exit code, the verdict token, the `gates:` and findings blocks at the top of the summary and the comment, the SARIF log or the job-log lines. The full report in the comment still carried the real lines, below the forged ones. Fixed at both ends. Every line of the text report now goes through one function that turns each control character, line feed, carriage return, NEL and Unicode line or paragraph separator into a space, so text from a gate or the repository cannot start a line; a package name is also escaped as a path already was. And the Action no longer searches: on a run with rules from a trust base the report's head block ends with `control-changes: count at report line A; N proposed, at report lines F to L; verdict at report line V`, and the summary reads exactly those lines (the preview's count line only when the preview header is two lines under the verdict line), still checking each one's shape. A line it was pointed at that is not what it should be is replaced by a placeholder, not dropped. Visible changes: that one new line in the text report on pull-request runs; a gate message that held a line break is now on one line; and on a run handed a trust base whose report names no control-change lines (a conductor older than this one, or a newer one whose head block has a line this Action does not know), the step summary says the control changes could not be read and points at the report, rather than showing no control-changes block; a run with no trust base, which has no such lines, shows no control-changes block. Each `proposed` line copied to the step summary is cut to 1000 bytes, ending `...`: an allow value has no length limit of its own, and GitHub drops a step summary over 1 MiB whole, verdict included (50 proposals with a 30,000-character allow value made one of 1.5 MB). On a pull request the Action refuses a `conductor-version` below its own pinned one, which is 1.0.0 from this release, so a pull-request run of this Action always gets a conductor that writes the line numbers. A commit of the Action between this fix and the 1.0.0 release still pinned 0.19.2, and its pull-request summary shows the could-not-be-read line in place of the control changes.
- Development-only dependency override: glob moves to 14.0.6 (GHSA-c6wh-w8c3-cv3g and GHSA-qxr8-q827-836c, moderate). It is not a runtime dependency of the published package.

### Changed

- The Action's `conductor-version` default and tag constant move to 1.0.0, `dep-guard-version` to 0.22.1, `vault-guard-version` to 1.15.0 and `intent-guard-version` to 1.11.0. The README's sample reports show conductor 1.0.0 with dep-guard 0.22.1 and vault-guard 1.15.0.
- SECURITY.md no longer calls conductor pre-1.0; the supported-versions table is unchanged (the latest published minor only).
- docs/upgrading.md gains the v1.0.0 row and a section on when to regenerate a vault-guard baseline.
- The clean summary line, which is all the pre-commit hook prints on a clean run, now says when the secrets gate skipped matches as placeholders: `secrets (vault-guard): N match(es) skipped as a placeholder, not reported; "vault-guard scan --verbose" lists the file and line of each.` (vault-guard issue 276). vault-guard has reported the count in its JSON since 1.13.4 (`run.placeholder_skips`); conductor ran the gate for that JSON and dropped it, so a test credential on a host such as example.net was skipped without a word. The clause appears only above zero, changes no count or exit code, and the full report lists the count with the gate's other run facts. In SARIF the vault-guard run's `properties.details` gains `placeholderSkips`, a number, or null from a gate older than 1.13.4. conductor never sees the skipped values.
- **`conductor init --hook` now writes the policy file when it refuses the hook (issue 206).** Before, any hook refusal (a `core.hooksPath` outside the repository, a foreign hook, another gate's hook without `--adopt`, a hook manager's generated or declared hook, an edited managed hook) wrote nothing and printed "nothing was written". It now writes `.guardrails.yaml` and the manifest exactly as a run without `--hook` would, prints what it wrote and then what it refused, and still exits 2, so the fix the refusal names is one command from done. `--json` output for such a run carries `hookRefused: true` beside `ok: false`, with the policy and manifest writes in `actions`. A script that read exit 2 from `init --hook` as "nothing was written" should read `hookRefused`. Refusals that are not about the hook (not a git repository, `--adopt` or `--force` without `--hook`, a manifest path outside the repository) still write nothing. Three refusal sentences that said "nothing was changed" now say the hook was not changed or written, and the refusal of another gate's own hook ends "or leave that hook as it is" where it said not to run init there.
- README quick start: the dry run is `conductor init --hook --dry-run`, so it previews the command that follows it, and the workflow recipe says the first pull request gets one "code scanning has recently been set up" comment per tool from GitHub's bot (issue 206).
- The intent gate is handed an unfrozen contract when the policy sets `require-frozen: false` under its `options` (issue 174). intent-guard scores a draft itself in that mode (`--no-require-frozen`), but conductor skipped the gate before calling it, with the no-contract reason, verdict-token nothing-checked and exit 0. It now runs the gate against the draft, in the place a frozen contract takes, and reports what the gate said, which can block. A frozen contract still comes first, and the report names the file as an unfrozen draft. The draft is used ahead of a spec the run would otherwise have imported (one named by a `Spec:` line or matched to the branch by name, and on a pull-request run one named by `--spec`), exactly as a frozen contract is, and the report says in a `note:` line which spec was not used. With `require-frozen` true or unset nothing changes. On a run without `--trust-base` the draft is the file in the working tree at a contract path, committed or not, with a symbolic link followed. On a pull-request run (`--trust-base`) the key is read from the base's policy and the draft is the regular file the base commit carries (a symbolic link there is could-not-run): a pull request that sets `require-frozen: false` on its own policy file, or adds a draft, does not hand anything to the gate. A draft it adds is a proposal, and when the base's policy sets `require-frozen: false` the proposal line says pull requests are judged against it as soon as it is on the base branch, without being frozen. This fails closed: with `require-frozen: false`, an empty or invalid draft on the base branch fails every pull-request run, including the one that repairs it, and the way out is to fix or remove the draft on the base branch directly (an administrator merge).
- `pnpm test` runs the suites that assert real wall-clock deadlines against stub gates (gate-runner-timeout, osv-base-comparison, osv-emptied-base, timed-out) serially, after the rest of the suite has run in parallel, so a loaded machine no longer moves the step their limits are reached at (issue 137). Their limits are unchanged.
- The README recipes pin conductor v0.19.2 by commit until the v1.0.0 tag exists, and then move to it.
- **The SARIF run list changes (issue 104): a gate that ran and failed now has its own run.** Before, a gate that could not complete (exited with a code that is not a verdict, wrote no report, printed output that could not be read, or was stopped mid-scan at its time limit) and had no findings of its own got no run, and its failure was only a `conductor/gate-failed` or `conductor/gate-output-unparseable` result in the `conductor` run. It now also gets a run under its own tool name with `invocations[0].executionSuccessful: false` and a `conductor/gate-did-not-complete` tool execution notification (level error) carrying the reason. Every gate run now carries `invocations[0].executionSuccessful`, `true` when the gate ran and its output was read. A gate that never ran (not installed, its program refused, version skew, a shallow history, a failed preparation) still gets no run. The `conductor` run is unchanged: `conductor/gate-missing` and `conductor/gate-failed` stay results, and its `executionSuccessful` is still `false` whenever any gate could not run. A consumer that counted runs to count gates that completed should read `executionSuccessful` instead.
- The Action's gates step now says "SARIF written to `<path>`, not uploaded by this action" in the job log and the step summary whenever it wrote a SARIF log, with one line on adding `github/codeql-action/upload-sarif` (issue 104). The Action has never uploaded the log itself; on a private repository with code scanning off nothing reads it.

### Fixed

- The pre-commit hook no longer says "a gate could not run" when conductor itself could not start (audit L4). With conductor on PATH and node not on it, the usual shape of a global install seen from a shell with a stripped PATH, the shell exits 127 and the hook gave the exit 2 line though no gate was involved. For 126 and 127 it now says conductor itself could not start, nothing was checked, and to put node on the PATH of the shell that runs git or run `conductor init --revert`. The commit is still blocked and the status still passed through. A hook written by an earlier `conductor init --hook` keeps its old line until `conductor init --hook` is run again, which replaces a hook nobody edited.
- Three hook refusals of `conductor init --hook` (a hook it did not write, and a hook generated by lefthook or by the pre-commit framework) told the reader to wire `conductor run --staged`, which runs every stage at commit time, the intent gate included. They now say `conductor run --staged --stage commit`, as the generated hook does (audit L3).
- Documentation: docs/policy-file.md, docs/commands.md, docs/intent-at-a-pull-request.md and docs/limits.md said a gate with `enforce: false` that could not run never makes the run exit 2. On a pull request, and under the Action's version pin, what conductor refuses before the gate has judged anything is exit 2 whatever `enforce` says; docs/policy-file.md now lists those reasons (issue 219). The README quick start said the hook runs every enabled gate; it runs the commit stage. The README recipes pin `actions/setup-node` by commit like every other action in them. The README and the runbook called `timeout-minutes: 30` an outer bound: it is a backstop for a hung job, since each spawn of a gate has the gate's whole limit to itself. No behaviour changes.
- The text report row of an intent gate that ran and checked nothing (no contract, require-frozen off) no longer prints `driftAction proceed`, a drift verdict for scoring that never ran. It prints the skip reason, the gate's own or, from an intent-guard older than 1.10.4 that gives none, "It found no contract to check against.", and no drift or budget fields (issue 174).

## [0.19.2] - 2026-12-06

**A patch release that moves the default dependency gate to dep-guard 0.21.0
(from 0.20.1) and the default secrets gate to vault-guard 1.13.6 (from
1.13.5); both are security fixes.** dep-guard 0.21.0 fixes
GHSA-259h-6jc3-q897: with `online: true`, dep-guard 0.20.1 and earlier could
send a name the repository defines itself (a workspace package, a local
Python project, a name on a private index) to a public registry. 0.21.0
never sends such a name and reports it unchecked online instead. On a
pull-request run, a name withheld only because of the change's own data now
makes dep-guard exit 2, which conductor reports as could-not-run, and
`onlineUnchecked: "note"` does not downgrade it; dep-guard's message says how
to resolve it. Runs without `online: true` are unchanged. vault-guard 1.13.6
finds private keys folded at narrow or uneven widths and connection strings
with an empty user, which 1.13.5 missed, so a run on this release can report
a finding the previous one did not; every private key 1.13.5 reported is
still reported. intent-guard stays at 1.10.6. Nothing in conductor's own
behaviour changes. `@vaultcompass/conductor` moves to 0.19.2 on npm and the
`conductor-version` default moves in lockstep.

On a pull request, the Action now refuses a `dep-guard-version` pin below
0.21.0 or a `vault-guard-version` pin below 1.13.6, as it refuses any pin
below the versions a tag ships; remove the pin or move it forward.

### Changed

- The Action's `dep-guard-version` default and tag constant move to 0.21.0, `vault-guard-version` to 1.13.6, and `conductor-version` to 0.19.2.

### Security

- Development-only dependency overrides: cross-spawn moves to 7.1.2 (GHSA-ghv9-86vm-4v8m critical, GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f high) and minimatch to 11.0.10 (GHSA-cf2h-pxjq-68xw high, two moderate). Neither is a runtime dependency of the published package. glob's moderate advisories, development-only under jest, are left for now.

### Changed

- The README recipes pin conductor v0.19.1 by commit, and its sample reports show conductor 0.19.1 with vault-guard 1.13.5.

## [0.19.1] - 2026-11-16

**A patch release that moves the default secrets gate to vault-guard 1.13.5
(from 1.13.4), a security fix.** vault-guard 1.13.4 and earlier treated a
tracked file whose path starts with two dots, such as `..env` or
`..cfg/creds.txt`, as outside the repository and skipped it without a word,
so a secret in such a file was missed; 1.13.5 scans those files. A run on
this release can therefore report a finding the previous one missed.
dep-guard stays at 0.20.1 and intent-guard at 1.10.6. Nothing in conductor's
own behaviour changes. `@vaultcompass/conductor` moves to 0.19.1 on npm and
the `conductor-version` default moves in lockstep.

### Changed

- The Action's `vault-guard-version` default and the tag constant move to 1.13.5, and `conductor-version` to 0.19.1.
- The macOS-only probe in the action tests checks what a UTF-8 locale really changes in the system bash (a glob range and the `${#var}` length count), and the comments in the test and in `action.yml` say what was measured. The step's behaviour is unchanged.

- The README recipes pin conductor v0.19.0 by commit, and its sample reports show conductor 0.19.0 with dep-guard 0.20.1 and vault-guard 1.13.4.

## [0.19.0] - 2026-11-16

**A minor release about the first hour with conductor.** Every full report
now leads with one line per gate that says whether it ran, and names the
findings that block. The pull request that adds the first `.guardrails.yaml`
is reported as a proposal, exit 0, where it used to fail with exit 2. A
blocked first run with no base says how many findings predate the policy and
what to do about them. One thing to check before upgrading: the text report
gained a head block, so a script that reads the `conductor run:` count line
by position needs to find it by its prefix. The Action's default gates move
to dep-guard 0.20.1 (from 0.20.0) and vault-guard 1.13.4 (from 1.13.3);
intent-guard stays at 1.10.6. Neither gate release changes which findings
are raised or what blocks: dep-guard 0.20.1 rewords a version-hygiene finding
whose spec did not move, and vault-guard 1.13.4 counts the values it declines
as placeholders. `@vaultcompass/conductor` moves to 0.19.0 on npm and the
`conductor-version` default moves in lockstep.

### Added

- An "existing findings" section in the text report. On a run with no trust
  base (a local run, a push, a scheduled run) that is blocked (exit 1, never
  a could-not-run exit 2) by the history or vulnerabilities gate, the report
  says how many findings are in
  commits made before the policy file was first committed, how many are in
  files gone at HEAD, and what to do: the stage split, each tool's own ignore
  mechanism (with the caveat that `.gitleaksignore` is uncounted) and each
  family gate's own baseline. Words only: the exit code, the verdict token
  and which findings block are unchanged. SARIF has no matching note yet.
- `conductor init` says, when gitleaks is detected, that the first run with
  no base judges all of git history, and, in a shallow checkout, that the
  history gate will not run until it is unshallowed.
- **One line per gate, where a reviewer already looks (issue 105).** Every
  full text report now carries, directly under the verdict token, one line
  per gate: `gate secrets (vault-guard 1.13.3): ran, exit 1, 1 blocking`, or
  `did not run (binary-missing)`, or `skipped (no contract)`, or `disabled
  (enabled: false)`. The Action copies those lines to the step summary, and
  the pull request comment leads with them. A gate that did not run never
  reads as one that passed. When the installed gate is not the version the
  action pinned, the line prints both: `did not run (version-skew), the
  action pinned 0.20.0`.
- **The blocking findings by name in the job log, the step summary and the
  comment (issue 144, the summary half).** A count of every finding, then
  the first ten that block, as gate, rule, place and reason, then `and N
  more blocking`. A finding that does not block is counted and not named;
  when none blocks the line is the count alone, `findings: 77 (0 blocking)`.
  The job log prints them when the report went to a file. Uploading the
  SARIF log by default is not part of this change.
- **The comment leads with the verdict, a row per gate and the named
  findings, with the whole report collapsed under them (issue 102, a first
  cut).** When the vulnerabilities gate compared the pull request with the
  base branch, the comment and the summary also carry `new in this pull
  request: N (vulnerabilities gate; M already on the base)`. No other gate
  compares with the base, so the line is absent when that comparison did not
  run, and nothing here scans the base a second time. A report with no
  per-gate line, which is what a conductor older than this one writes, is
  posted as it always was.
- **The pull request that adds the first `.guardrails.yaml` is reported as a
  proposal, exit 0, instead of failing (issue 101).** With the new
  `run --adoption-proposal` flag, which the Action passes on a pull request
  into the repository's default branch, a base with no policy and a pull
  request that adds one runs the policy the pull request adds and reports
  what it would do: the verdict token is `proposal (N)` or
  `proposal-nothing-checked`, line 3 says `proposal: no .guardrails.yaml on
  the base branch, so nothing here was enforced; N would block once this
  policy is on the base branch`, the findings are headed `would block once
  the policy is on the base`, and the SARIF log carries
  `properties.trustBase.proposal`, a `conductor/proposal-run` warning and
  `proposal: true` on every result. Only `enabled`, `stage` and `enforce`
  are taken from the proposed policy, from the committed file; `command`,
  `args`, `options`, `timeout-seconds`, `present-on-base` and
  `report.format` are listed as proposed and not applied. **It exits 2, as
  an ordinary could-not-run, when a gate the proposed policy enforces could
  not run**, so a setup fault is still a red check on the pull request that
  can fix it. It is refused, exit 2 as before, unless the policy file is
  absent from the base, from every merge base of the base and the pull
  request, and from the base branch's own first-parent history; the
  repository is not shallow; and no `GIT_` variable outside a short
  allowlist is set. So a base whose policy was deleted does not get a green
  proposal from a later pull request: that policy has to be landed on the
  base branch by someone allowed to merge without the check. Without the
  flag nothing changes for any caller of the CLI.
- **`no-policy:` and `policy-removed:` lines.** A pull-request run where
  neither the base nor the pull request has a policy file now says, on line
  3, the step summary and the comment, that the workflow checks nothing
  until a policy is on the base branch (still exit 2). A push run in Actions
  with no policy file at all appends the same line to the step summary. A
  pull request that deletes the policy file is still judged by the base
  branch's rules, and now carries a `policy-removed:` line saying what
  merging it does.

### Changed

- **The text report has a head block.** Lines 1 and 2 are still the version
  and the verdict token, and a present-on-base or intent-spec line still
  follows them first. The per-gate lines and the named findings come next,
  before the `conductor run:` count line, which used to be line 3 of a
  report with neither of those lines. A script that reads the count line by
  position needs to find it by its `conductor run:` prefix instead.
- **A refused trust base prints its refusal once on every surface**, with
  each gate as `did not run (trust base refused)` and no gate section. A
  report written to a file or a pipe used to repeat the refusal in every
  gate's section and finding; only a terminal got the short form. The
  compact body the comment gets on a refusal gains the fixed trust-base line
  and the per-gate lines.
- The README quick start is now the stage split: pull requests at stage `ci`,
  pushes to main at stage `push`, a daily scheduled full scan and a manual
  run, with `fetch-depth: 0` and what the split gives up stated beside it.
- The history-shallow could-not-run detail on a run with no base no longer
  speaks of a range from the base or of a pull request. Enforcement is
  unchanged.
- The verdict, the verdict token, the exit code and the SARIF log are
  unchanged by the three entries above.
- **A base policy file that does not parse is a refusal with a report.** On
  a pull-request run it used to end the run with one line on stderr and no
  report, so the step summary and the comment had nothing. It is now a
  refused trust base like any other: exit 2 as before, with the parse error
  in the report. An empty policy file on the base is the same refusal, never
  a base without a policy.
- **Every git call conductor makes ignores graft files** (`GIT_GRAFT_FILE`
  is pointed at a path that cannot exist). The Action's fetch step already
  did this for its own calls.
- **Replace refs can no longer be turned back on by git configuration.**
  conductor set `GIT_NO_REPLACE_OBJECTS` on its git calls, but
  `core.useReplaceRefs=true` in the repository's configuration, a global
  one, or a `GIT_CONFIG_COUNT` entry overrides that variable, and a replace
  ref could then stand in for the base commit: on a pull-request run the
  base policy could be read from another commit. Every git call conductor
  makes, and every git call in the Action's fetch step, now also passes
  `core.useReplaceRefs=false` and `core.commitGraph=false` on its command
  line, which no configuration outranks. This needed write access to the
  git directory, the home directory or the job environment before conductor
  ran.
- A gate conductor starts receives `core.useReplaceRefs=false` as one more
  numbered `GIT_CONFIG` entry, appended after the caller's own entries, and
  receives `core.useReplaceRefs=false` and `core.commitGraph=false` appended
  to `GIT_CONFIG_PARAMETERS`. A count git refuses is left unchanged, and the
  caller's parameters value is not trimmed. `GIT_TEST_COMMIT_GRAPH` is
  removed from that environment, from the environment of conductor's own
  git calls, and from the fetch step.
- **The wording of a refusal on a base with no policy** now says which case
  it is: the pull request's own policy file cannot be read (with git's
  reason), does not parse (with the error), or there is none on either side.
  The sentence for a pull request that adds a readable policy, without the
  new flag, is unchanged.

### Fixed

- A refused run's text report no longer says `rules from <ref>` with a
  count of proposed control changes, when no rule was read and no gate was
  asked. It says the trust base was refused and no rules were read.
- A refused run's text report no longer counts `N gate(s), N finding(s)`
  for a run in which nothing ran. It says no gate ran and nothing was
  checked.

- A could-not-run headline now quotes the gate's own stated reason (issue 178).
  When the gate wrote JSON and it carries `couldNotRun`, that field is quoted
  (its message and its code). Otherwise, when stderr contains a `note (...)`
  or `warning (...)` line, the last line that is neither is quoted, so a
  dep-guard 0.20.0 note no longer hides the could-not-run line. Any other
  stderr keeps the previous line. The verdict, the exit code and the findings
  are unchanged.

## [0.18.1] - 2026-11-09

**A patch release that moves the Action's default gates.** dep-guard moves
from 0.18.2 to 0.20.0, vault-guard from 1.13.1 to 1.13.3 and intent-guard from
1.10.4 to 1.10.6. Each of those gate releases can newly block or fail a run
that passed before, so read their changelogs before upgrading: dep-guard 0.19.0
reports a non-boolean install-script flag as lockfile tamper, and 0.20.0 adds a
named-package deny list (configured in dep-guard's own `.dep-guard.json`, not
in the conductor policy) and makes a plain `--base` run with an invalid or
symlinked base config a could-not-run; vault-guard 1.13.2 moves its ignore
library to version 7, which changes what some ignore patterns exclude; and
intent-guard 1.10.6's fixes can newly block. `@vaultcompass/conductor` moves
to 0.18.1 on npm and the `conductor-version` default moves in lockstep.
conductor's own behaviour and output do not change.

### Changed

- docs/INVARIANTS.md cites code by name rather than by line (issue 170):
  `src/run.ts#runAll` for a top-level declaration, `action.yml#runs.steps.gates`
  for an action.yml key path, and a test by its title, and
  `pnpm lint` fails a name its file does not declare and any line citation
  into `src/`, `tests/`, `scripts/` or `action.yml`, written as FILE:LINE
  or in the common prose forms such as `src/run.ts line 10`, so a moved
  line no longer leaves a citation pointing at the wrong code.
- Internal structure only, no change to any output: every rule id the
  umbrella writes is now listed once in `src/rule-ids.ts` with its class,
  and `src/osv-coverage.ts` takes its ids from there; `escapeNonAscii` moved
  to a dependency-free `src/escape.ts`, re-exported from `src/policy-diff.ts`
  so its importers are unchanged.

## [0.18.0] - 2026-11-04

**A security release, through its dep-guard default.** It moves the Action's
default dep-guard to 0.18.2, a security release of that gate; see dep-guard's own
changelog. Upgrade for that. Three other changes: the Action judges a pull request
whose base moved while its job was queued against the commit the merge ref was
built from (issue 159), the intent gate's no-contract skip line is short
and links the rules (issue 103), and the backward-pin refusal prints the line to write
(issue 145). The other gate versions are unchanged: vault-guard 1.13.1 and
intent-guard 1.10.4. `@vaultcompass/conductor` moves to 0.18.0 on npm and the
`conductor-version` default moves in lockstep.

### Changed

- On a `pull_request` run whose base branch has moved to a commit with the
  merge ref's exact tree, as when a pull request lands while its job is queued,
  the Action now judges the run against the commit the merge ref was built from
  and prints a notice naming both, instead of every gate being could-not-run
  with exit 2 (issue 159). Equal trees are not treated as proof of a merge and
  skip nothing on their own: the gates run against that commit and report what
  they find, which on the limit stated in docs/INVARIANTS.md can be a contract
  gate with nothing to check. It needs a full clone and the same control files
  at both commits; otherwise the refusal stands.
  docs/pull-request-trust-boundary.md lists the conditions. Direct CLI use is
  unchanged.
- The intent gate's no-contract skip line is now one sentence and a link to
  docs/intent-at-a-pull-request.md (issue 103), plus one sentence when the branch
  name cannot choose a spec or an earlier release's match no longer applies. It
  repeated about sixty words on every pull request of a repository with no
  contract; the rules it restated were already in
  docs/intent-at-a-pull-request.md. That page now also says how a repository
  that does not use the intent gate switches it off (`enabled: false`), and
  docs/policy-file.md points to it. No check, verdict or exit code changes.
- The Action's backward-pin refusal prints a second stderr line giving the
  literal line to write, for example
  `conductor: the line to write: dep-guard-version: 0.18.1` (issue 145). The
  first line and the refusal itself are unchanged.
- The README's spelled-out workflow example no longer pins the three gate
  versions, so it takes the recommended shape: the defaults travel with the
  tag, and an exact forward pin can be added when needed.
- The Action's fetch, gates and fallback render steps set
  `GIT_NO_REPLACE_OBJECTS=1`, as the CLI's own git calls already did, so the
  decision to move the trust base and every gate's own git reads see the
  commits' own objects. The fetch step also reads through a graft file, for its
  decision to move the trust base. Keeping pull-request code out of the job stays
  the precondition; README.md lists what it covers.
- On a run judged against the commit the merge ref was built from, the text
  report and the SARIF log (`conductor/base-moved`, a notification) now say the
  base branch moved past the merge ref and name its tip. The Action passes the
  tip to the CLI for display; nothing decides on it, and the CLI ignores a value
  the repository does not bear out.
- An intent gate with a contract and no changed paths no longer gets "every
  enabled gate ran": the verdict says it ran on an empty change set, the token
  is `nothing-checked` when no other gate checked anything, and the SARIF log
  carries the same sentence as a notification (`intent-guard/empty-change-set`).
  No exit code changes.
- `conductor/nothing-to-scan` is now a SARIF notification rather than a result:
  it is true on every run until a lockfile is added, so it was a permanent note
  alert. The text report still prints it and no exit code changes.
- The note on files not handed to osv-scanner now says "dependency files"
  rather than "manifests", since it lists workflows and lockfiles too, and names
  a `package.json` with no handed JavaScript lockfile in its directory or an
  ancestor. The verdict is unchanged.
- A trust base refused for carrying HEAD's tree no longer promises a later push
  to a pull request that has landed: it says nothing re-runs the check, that the
  run stays red and its changes went unchecked here, and that the Action's
  fallback needs a full clone (`fetch-depth: 0`). Still exit 2.
- The per-gate log line for an intent gate that ran with no contract now says
  `skipped (no contract)`, the words the pull-request path uses, with its exit
  code.
- SECURITY.md's supported table names no version, so it cannot fall behind a
  release.
- The README and AGENTS.md no longer say the umbrella raises five findings: three
  can fail a run, and the rest are notes that never count toward the exit code.
- The pull-request comment for a run that stopped before any gate points at the
  named step's output in the job log, since a refused input is plain step output
  rather than an error annotation.

## [0.17.0] - 2026-11-02

**A security release.** It closes the findings of the 2026-11-01 cohesion
audit, and moves the Action's default gates to dep-guard 0.18.1, vault-guard
1.13.1 and intent-guard 1.10.4, the fix-forward releases from that audit.
`@vaultcompass/conductor` moves to 0.17.0 on npm and the `conductor-version`
default moves in lockstep.

Fixes from the 2026-11-01 cohesion audit.

### Security

- A path given under a gate's `options:` is now vetted on a pull request
  exactly as one given in `args:` is (audit MB1, present since `options:`
  existed). The options block is rendered into the gate's argv, but only
  `args:` was read for paths, so a base policy of
  `dependencies: {product: dep-guard, options: {corpus-dir: corpus}}`, the
  documented way to pass a gate a flag (docs/policy-file.md), let a pull
  request empty `corpus/aliases.json` and `corpus/top.json` and get exit 0,
  clean, zero proposals; the same corpus written in `args:` was already
  refused. Every `options:` value is now read as the gate receives it
  (`--name value`) and goes through the data rule `args:` values get: a
  directory given as a value must be the same tree at the base and the
  head, a file must be the base's bytes, a code-extension value keeps the
  interpreter rule, and a word is a word. That holds for every `command:`,
  and with no `command:` at all. A corpus outside the repository, given by
  absolute path, is accepted as before. Upgrading: no policy change is
  needed; a pull request that changes a path an `options:` value names is
  now could-not-run, as it already was for `args:`, so land such a change
  on the base branch first. Two consequences to check for: an `options:`
  value naming a path that exists on disk but is not tracked at the base
  (`node_modules`, a build directory) is now refused on every pull request,
  and one naming a tracked directory is refused on any pull request that
  touches that directory. An untracked on-disk path has to leave
  `options:`, be named by a path outside the repository, or become tracked
  at the base; moving it to `args:` does not help, since an untracked path
  is refused there too, positional or not, and turning an exclude-type
  value into a positional would make it a scan target. A tracked directory
  needs its changes landed on the base branch first. The only `options:` examples the docs give, `fail-on` and
  `require-frozen`, name no path and are unaffected.
- Every path conductor vets on a pull request, a gate program, a script in
  `args:`, a data path in `args:` or an `options:` value, is now also judged
  exactly as written at HEAD (audit MB2, present since the trust-base checks
  existed). The checks compared only the spellings resolved on the head's
  disk, so a head that replaced a directory on the path with a symbolic link
  to another directory the base already tracked, such as `data -> alt` for
  `--corpus-dir=data/corpus`, or `tools -> stub` for `args: [tools/scan]` or
  an in-tree `command:` under `tools/`, had the path judged as the target the
  base approved while the gate read through the link, and passed. A
  directory on the written path that HEAD holds as a symbolic link now
  refuses the gate, with a message that names the link and says the pull
  request changed the path it is judged by; the written path is also judged
  by the same rule as every other spelling, and a positional scan-target
  directory that HEAD holds as a link is refused. The disk is asked too:
  any component of the written path, the last one included, that is a
  symbolic link on disk which HEAD's tree does not declare at that exact
  spelling refuses the gate. That closes the case-insensitive filesystem
  shape (macOS by default), where a head adds a link entry `data` beside
  the base's `Data/`, a checkout leaves only the link on disk, and the
  tree still answers that `Data` is the base's directory. A refusal of a
  code-extension `options:` value now names `options:`, not `args:`. The
  preview under the
  proposed rules refuses the same shapes. Upgrading: a policy that names a
  path through a symbolic link committed in the repository is now refused
  on every pull request, even when the link itself is unchanged; name the
  directory the link points at instead.

### Fixed

- SECURITY.md lists 0.16.x as the supported version (audit N2). It still
  said 0.15.x after 0.16.0 was published.
- The release workflow's comment on the publish job no longer says the npm
  trusted publisher is bound to the `npm-publish` environment (audit N3).
  The job runs in that environment, which is the approval gate; the
  npm-side environment binding is not configured.
- The release classifier's CHANGELOG heading check now escapes every
  regular-expression metacharacter in the tag's version text, not only dots,
  through a new `escapeRegExp` helper. The text has already passed an
  exact-semver check by then, so no released tag was affected; the escape is
  now correct on its own (CodeQL js/regex-injection).
- Two gate-runner tests compare version text literally instead of building a
  pattern from it with only dots escaped (CodeQL js/incomplete-sanitization).
- `options: require-frozen: true` on the intent gate no longer makes the gate
  could-not-run (issue 161). It rendered `--require-frozen`, which
  intent-guard's `check` refuses as an unknown option (its help lists only
  `--no-require-frozen`; on is the default), so every directly spawned run
  (a push with no base, the pre-commit stage, a local `conductor run`)
  reported `conductor/gate-output-unparseable`. A `true` option is now left
  off the command line when the gate's own help, as recorded in conductor's
  per-gate table of value-less flags, has a value-less `--no-<key>` and no
  value-less `--<key>`: true is then that gate's default. The rule is
  general across gates, not an intent-guard special case, so it also
  covers gitleaks `banner` and `color` and osv-scanner `ignore` and
  `resolve`, whose positive spellings those binaries refuse (gitleaks:
  unknown flag; osv-scanner `scan source`: flag provided but not defined)
  and which were could-not-run before. No gate today has a valued
  `--<key>` beside a value-less `--no-<key>`, the one shape the rule would
  misread. `false` still renders `--no-<key>`, and every other flag renders
  as before.
- An intent gate that ran and checked nothing is now reported that way on a
  directly spawned run, as the pull-request path already reports a
  no-contract skip (issue 103, umbrella half). intent-guard 1.10.4 keeps
  JSON status `ok` with require-frozen off and no contract and adds a
  `skipReason`; conductor now prints that reason under the gate, names the
  gate in the one-line summary's "Nothing to check against" clause, and
  adds the `intent-guard/no-contract` notification to the SARIF log, so the
  text report, the pull request comment and SARIF agree. The SARIF
  notification and the summary clause also cover an older intent-guard that
  reports no contract found with require-frozen off. A future status
  `skipped` is accepted and read the same way; a skip that carries a
  finding, a `skipped` status with no reason, and any other unknown status
  are still unparseable.

## [0.16.0] - 2026-10-28

**A security release.** It closes the trust-base gate-program and
interpreter-argument gaps found in the 2026-10-28 audit, and moves the
Action's default gates to dep-guard 0.18.0, vault-guard 1.13.0 and
intent-guard 1.10.3, all security releases. `@vaultcompass/conductor` moves
to 0.16.0 on npm and the `conductor-version` default moves in lockstep.

Fixes from the 2026-10-28 audit.

### Security

- A non-executable `.js` `command:` whose name is not a gate name is no
  longer treated as the gate itself (audit MB1, introduced in 0.15.0). Its
  subcommand word was exempt from vetting, so a base policy of
  `command: /opt/run-gate.js` (a dispatcher that loads the script its first
  argument names) with `args: [scan]` let a pull request rewrite `scan.js`
  and get exit 0, clean, zero proposals. Only the command's file name now
  decides whether it is the gate: `vault-guard` or a vendored
  `vault-guard.js` is; anything else, executable or not, is vetted as an
  interpreter. The 0.15.0 entry below said the exemption held "only when
  `command:` is the gate itself"; that is now true.

### Fixed

- A gate's own data arguments no longer make it could-not-run on every pull
  request (audit N1, introduced in 0.15.0). With `command:` named like the
  gate, `args: [git, --config=.gitleaks.toml]` was refused on any pull
  request because a root-level file was vetted as code, and the message
  called the rules file "the gate program" and said to move a vendored gate.
  When `command:` is the gate itself its args are now read as data, and
  what each path is comes from the base tree, not the head's disk: a file
  must be the base's bytes, but its directory is not compared and a file at
  the root is fine; a directory given as an option's value (dep-guard's
  `--corpus-dir=corpus`, the word after `--corpus-dir`, or a joined short
  option such as `-ccorpus`) must be the same tree at the base and the
  head; a positional directory (`scan src`, `scan .`) is a scan target and
  is not compared; a path the base lacks is refused if the head has
  anything there. A word after an option written with no `=` is read as
  that option's value, unless the gate's own help says the option takes no
  value (a short per-gate list, so `osv-scanner scan source -r .` still
  scans `.`); after any other flag, put scan targets before the flags. An entry with
  a code extension (`.js`, `.py`, `.sh` and the like) keeps the interpreter
  rule whatever the command is named. Every other command keeps the 0.15.0
  rule, and its refusals now name the entry as a file in `args:` rather
  than "the gate program". Upgrading: a gate binary installed under another
  name is still vetted as an interpreter; point `command:` at a file (or a
  link outside the repository) named like the gate to have its args read
  as data. (A first version of this fix, reviewed before release, left a
  directory in a gate-named command's args unvetted, which let a pull
  request rewrite dep-guard's corpus and pass; it never shipped.)
- An unenforced gate that checked nothing, such as a push-mode intent gate
  with no contract, no longer gets the note "It found nothing to block on
  here"; the note now says it checked nothing and that this is not a clean
  result (audit N5).
- The trust-base refusal for a base that carries the same tree as HEAD now
  gives the likely cause: the pull request was merged while the job was
  queued, so nothing needs fixing and a later push re-runs the check. The
  verdict is unchanged, could-not-run.
- Tests now pin three head-path escapes in the text report (a package's
  manifest, a single osv-scanner entry's lockfile, the verbose lockfile
  list) and the preview's refusal of an in-tree link in `args:`, each of
  which a mutation left green (audit N2, N3). No behaviour change.

## [0.15.0] - 2026-10-28

**A package release, a minor: a pull-request run that was green can now be
could-not-run.** `@vaultcompass/conductor` moves to 0.15.0 on npm and the
action's `conductor-version` default moves to `0.15.0` in lockstep, because
the trust-base argument check and the version probe fix are in the CLI. Two
gate defaults move: dep-guard 0.17.0 and intent-guard 1.10.2 (vault-guard
stays 1.12.1). Fixes from the 2026-10-27 audit.

### Security

- An interpreter `command:` no longer lets a pull request choose its own
  judge through `args:` (audit B1, pre-existing since the program check
  arrived). With a base policy of `command: /usr/bin/node` and
  `args: [tools/gate/run.mjs, scan]`, only Node was vetted, so a pull
  request that rewrote `tools/gate/run.mjs` to print an empty result got
  exit 0, "clean" and zero proposals. On a run with `--trust-base`, every
  `args:` entry that names a path inside the working tree now goes through
  the same check as the program, and so does every file an interpreter
  could load for it instead: `<entry>.js`, `.mjs`, `.cjs`, `.json` and
  `.node`, because Node runs `tools/gate.js` over the directory
  `tools/gate/` and `run.js` for a bare `run`. A file must be byte for byte
  the base's with its directory unchanged (a sibling the pull request adds
  is refused), a directory must have the same tree at both refs, and the
  repository root is refused. `--name=value` is read for its value; an
  option with no `=` and a word that names nothing on disk are never
  refused; the gate's own subcommand words (`scan`, `source`) are exempt
  only when `command:` is the gate itself, never for an interpreter; a
  script outside the tree is accepted. The preview under the proposed rules
  refuses an in-tree `args:` candidate outright, as it already did an
  in-tree `command:`.
- Upgrading: a repository whose policy hands an interpreter a script it
  keeps in the tree, and whose pull requests change that script or anything
  beside it, now sees that gate as could-not-run (`gate-program-refused`,
  exit 2) on those pull requests, enforced whatever `enforce:` says. Land
  changes to the script on the base branch first, or install it outside the
  repository. A gate binary installed under another name is treated as an
  interpreter, so a `scan` or `source` directory beside it is vetted. Not
  vetted: a module name (`python -m pkg`), code passed as a string
  (`node -e`, `bash -c`), and a package runner such as `npx`, which resolves
  the gate from the head's own `node_modules`; name the script by its path.
- The preview under the proposed rules escapes every character outside
  printable ASCII as `\uXXXX` in its report block, job log lines and SARIF
  notes (audit N3). A head `.vault-guard.json` pattern name can reach the
  preview, and a right-to-left override in one reached the pull-request
  comment intact. The primary text report escapes finding file paths the
  same way, because a pull request names its own files; other primary gate
  text and every SARIF path are printed as the gate gave them.

### Changed

- **The umbrella now installs `dep-guard` 0.17.0 and `intent-guard` 1.10.2
  by default, up from 0.16.1 and 1.10.1.** dep-guard 0.17.0 reads local
  targets under `node_modules` and name-checks lock entries the manifest
  does not declare. intent-guard 1.10.2 counts file names again when they
  sit in quotes, emphasis, escapes, HTML and Unicode punctuation. The
  `TAG_DEP_GUARD_*` and `TAG_INTENT_GUARD_*` constants in `action.yml` move
  in lockstep with the defaults, since those constants are what the
  pull-request backward-pin rule measures a pin against; the dep-guard
  pull-request-mode floor (`TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts`)
  is unchanged.

  **What can newly turn a run red.** A repository that is green today can
  newly fail where a local dependency target under `node_modules` or an
  undeclared lock entry is now checked, or where an intent file name that
  was hidden by quotes, emphasis, escapes, HTML or Unicode punctuation is
  now seen. **The consumer cost.** On a pull request, an explicit
  `dep-guard-version` below `0.17.0` or `intent-guard-version` below
  `1.10.2` is refused; remove the input or raise it. Outside a pull request
  an explicit pin is unaffected. To hold back, stay on the previous action
  tag, v0.14.0.

### Fixed

- The version probe for an interpreter `command:` asks the script in
  `args:`, not the interpreter (audit N4): `node tools/gate/run.mjs scan` is
  asked `node tools/gate/run.mjs --version`, and a directory or bare name is
  passed as written (`node tools/gate --version`). Before, Node's own version was
  reported as the gate's and checked against the trust-base floors, and an
  expected-version pin under the Action made an honest interpreter-run gate
  could-not-run.
- README CI examples recommend Node `22.23.4`, the patched release this
  repository's own release job uses, instead of `22.11.0`.
- SECURITY.md names 0.15.x as the supported minor; it still named 0.4.x.
- docs/INVARIANTS.md: the program-check citations are re-derived, and three
  claims that held in code but were not pinned by a test now are (the
  step-summary shape anchor, the osv-scanner base shortcut's regular-file
  check, and three of the four preview error wrappers).

## [0.14.0] - 2026-10-26

**A package release.** `@vaultcompass/conductor` moves to 0.14.0 on npm and the
action's `conductor-version` default moves to `0.14.0` in lockstep, because the
new `preview` input needs a CLI that understands `--preview`. The gate defaults
are unchanged.

### Added

- A preview under the proposed rules on pull-request runs (issue 100). Each
  gate whose `enabled` or `stage` the pull request changes runs once more (a
  role the head switches off is skipped)
  under the base policy with only `enabled`, `stage` and `enforce` taken from
  the head, and what it would have said prints after the verdict, in the job
  log, as note-level `conductor/preview-under-proposed-rules` SARIF
  notifications and as one line in the step summary. It decides nothing: the
  exit code, the verdict token and the SARIF results are unchanged; in the
  full (`--verbose`) report lines 1 to 4 are untouched, and in the one-line
  clean form the primary report is a byte-for-byte prefix. The intent gate is
  deferred. New `conductor run --preview` flag and Action `preview` input,
  which defaults to `true`.
- Upgrading: a workflow on the old `timeout-minutes: 5` recipe can be killed
  mid-preview on a pull request that flips a gate's `enabled` or `stage`.
  Raise it to the primary run's need plus 5 minutes, or set `preview: 'false'`.
- The whole preview has a hard deadline of 300 seconds, each spawn is killed
  with SIGKILL at it, and the pull-request comment is cut at 60000 characters,
  preview block first.
- README recommendations: set the step's `timeout-minutes` to at least the
  primary run's need plus 300 seconds, and check out with
  `persist-credentials: false`.
- SARIF run properties carry the rendered per-key policy change lines under
  policyChanges.
- The Action's job log and step summary now print the control changes a pull
  request proposes (issue 100). `conductor run` writes the count and one
  `conductor: proposed <product> <line>` line per proposal to stderr, and the
  gates step copies the count line and up to 50 proposed lines into the step
  summary under `control changes:`, with `pr-comment` off or on. A line that
  holds a backtick or a character outside printable ASCII is replaced by a placeholder.

### Changed

- A changed `.guardrails.yaml` on a pull request is now reported one line per
  changed key (issue 100), naming the gate, the key and the old and new value
  (`policy: gates.dependencies.enabled true -> false`), where it used to say
  `policy changed in this pull request`. The head file is parsed for the
  comparison only and never acted on. A head that is absent or does not parse
  gets one line saying its changes are not known. The count in "N control
  change(s) proposed" is now per key: five changed keys count as five control
  changes, where they counted as one.

## [0.13.2] - 2026-10-20

**A patch package release that can turn a green run red.**
`@vaultcompass/conductor` moves to 0.13.2 on npm and the action's
`conductor-version` default moves to `0.13.2` in lockstep. The gate defaults
are unchanged (dep-guard 0.16.1, vault-guard 1.12.1, intent-guard 1.10.1).

### Fixed

- **An off-pin intent-guard whose preparation fails is now version-skew,
  exit 2, instead of a pass.** On a pull-request-shaped run the intent
  gate's preparation (import-spec, then freeze) ran the resolved
  intent-guard before the expected-version check, and a failed preparation
  ended the gate before that check was reached. So on an Action push run
  with the `spec` or `base-ref` input set, `enforce: false` on the intent
  gate, and an older intent-guard devDependency in node_modules/.bin whose
  import-spec or freeze failed, the run reported an unenforced
  preparation-failed and exited 0. The version is now decided before the
  preparation, with the same probe and the same message as every other
  gate: an off-pin build is `version-skew` and an unreadable one
  `version-unverified`, both enforced, and neither is spawned for
  import-spec or freeze. This can turn a green push run red. Under a trust
  base the exit was already 2; the reason now reads `version-skew` instead
  of `preparation-failed`. Because the version is decided first, an
  off-pin build is `version-skew` on a pull-request-shaped run even when
  the repository has no spec or waives it, where it used to be skipped;
  that matches what the gate already reported on any other run. Runs
  without the Action's expected version are unchanged, and so is an on-pin
  build whose preparation fails.

### Changed

- **The action tag now ships conductor 0.13.2, and the gate defaults are
  unchanged.** **The consumer cost.** An explicit `conductor-version` below
  `0.13.2` (0.13.0 or 0.13.1 included) is refused on pull requests once this
  tag ships; remove the input or raise it. Workflows that leave the input
  unset take the new default.

## [0.13.1] - 2026-10-19

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.13.0 on npm and the action's
`conductor-version` default stays `0.13.0`.

### Changed

- **The umbrella now installs `dep-guard` 0.16.1 by default, up from
  0.15.0.** This covers dep-guard 0.16.0 and 0.16.1 together. The gate now
  judges a manifest under `ignorePaths` when the change makes it a project,
  follows symbolic links physically, fails closed on an online name it could
  not check, and holds Python commit pins to a strict form. The
  `TAG_DEP_GUARD_*` constants in `action.yml` move in lockstep with the
  default, since those constants are what the pull-request backward-pin rule
  measures a pin against; the dep-guard pull-request-mode floor
  (`TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts`) stays at 0.10.1.

  **What can newly turn a run red.** A repository that is green today can
  newly fail where a manifest sits under an ignored path, where a symbolic
  link led the old scan elsewhere, where an online name could not be
  checked, or where a Python commit pin is not in the strict form. **The
  consumer cost.** On a pull request, an explicit `dep-guard-version` below
  `0.16.1` is refused; remove the input or raise it. Outside a pull request
  an explicit pin is unaffected. To hold back, stay on the previous action
  tag, v0.13.0.

## [0.13.0] - 2026-10-18

**A minor release: it adds two exit 2 cases.**

### Security

- **On a pull request, a deleted or moved lockfile is cleared only by a
  replacement of its own ecosystem, and never by a symbolic link.** Since
  0.12.0 a lockfile the base had packages in and the head deleted or moved
  is could-not-run unless a populated lockfile new in the pull request sits
  in the same directory. Any lockfile counted: a new one-package Cargo.lock
  cleared a deleted package-lock.json, and so did a committed symbolic link
  named pnpm-lock.yaml pointing at another directory's populated lockfile,
  which osv-scanner follows. The replacement must now also be of the
  removed file's ecosystem family (JavaScript, Python, Rust, Go, Ruby,
  PHP, JVM, .NET, Hex, Dart, Swift, Conan, R or Haskell, read from the same
  table that lists the lockfile names osv-scanner is handed; a name with no
  family matches nothing) and a regular file in the head's index (git mode
  100644 or 100755, not a 120000 symbolic link). An npm-to-pnpm or
  npm-to-yarn migration in the same directory still passes. A regular-file
  copy of a same-family lockfile from elsewhere still clears a removed one;
  that needs a content tie and is still open. (Operator ruling 2026-10-18,
  from the adversarial review of 0.12.0's lockfile check.)

  **The consumer cost.** A pull request that deletes or moves a lockfile
  and adds only a lockfile of another ecosystem beside it, or only a
  symbolic link, now exits 2 with reason `lockfile-emptied` instead of
  passing. Plain runs are unchanged. **Remedy:** add the real replacement
  lockfile for the same manifest (a regular file, of the same ecosystem) in
  the same pull request, or remove the manifest's dependencies with it.

### Changed

- **Under the Action, a gate whose version is not the action's pin is
  could-not-run (exit 2).** 0.12.0 warned and still ran it; its changelog
  announced this. When the Action's expected-version signal is set (the
  `CONDUCTOR_EXPECTED_*_VERSION` variables its run step passes from the
  `dep-guard-version`, `vault-guard-version` and `intent-guard-version`
  inputs) and the resolved dep-guard, vault-guard or intent-guard reports
  another version, wherever it was found (`node_modules/.bin`, `PATH` or a
  policy `command:`), conductor does not run it: reason `version-skew`,
  naming the expected and found versions, where the binary came from and
  the remedy. A gate whose version cannot be read at all under the signal
  is could-not-run too, reason `version-unverified`: the run was told which
  build must judge it and cannot show that this is it. Both are enforced
  whatever the policy's `enforce` says, and `advisory` never touches exit
  2. The job-log line, annotation and step-summary line 0.12.0 printed as
  warnings are now errors (`::error::`), and the text report and SARIF note
  say the gate was not run. Resolution order is unchanged, and a plain
  `conductor run` without the signal is unchanged.

  **The consumer cost.** A push run whose repository has a gate
  devDependency at a version other than the action's pin, which
  `node_modules/.bin` resolves ahead of the action's install, now exits 2
  instead of running the stale gate with a warning. So does a run with a
  second install of a gate earlier on `PATH`, or a policy `command:`
  pointing at another build. **Remedy:** bump the devDependency to the
  pin, or remove it (the action installs the gate itself); remove the
  other install from `PATH`; or point the `command:` at the pinned
  version, or remove it. **Watch the push run, not the pull request.** A
  pull request never consults `node_modules/.bin`, so the pull request
  that moves the action, or a gate devDependency, on its own is green, and
  the exit 2 first shows on the push run to the default branch after
  merge. The pin includes the action's default gate versions, which move
  with action releases, so a Dependabot or Renovate bump of the action
  alone, or of one gate devDependency alone, gives a green pull request and
  a red default branch: move the action and the gate devDependencies in
  the same pull request. A version probe that times out under the Action
  is enforced too, whatever the policy's `enforce` says.

- **The action tag now ships conductor 0.13.0, and the gate defaults are
  unchanged** (dep-guard 0.15.0, vault-guard 1.12.1, intent-guard 1.10.1).
  **The consumer cost.** An explicit `conductor-version: 0.12.0` (or any
  lower version) is refused on pull requests once this tag ships; remove
  the input or raise it. Workflows that leave the input unset take the new
  default.

## [0.12.0] - 2026-10-18

**A minor release: it adds an exit 2.**

### Security

- **On a pull request, emptying, deleting or moving a lockfile no longer
  hides the dependencies it held.** A head that rewrote a tracked lockfile
  to `{}` (or to anything osv-scanner reads no packages from), deleted it,
  or moved it with `git mv` silenced the vulnerabilities gate for it and
  could pass with only a `lockfiles-empty` or `lockfile-no-longer-scanned`
  note. On a run with a trust base, conductor now copies the base version of
  each such lockfile (every handed lockfile when osv-scanner read nothing at
  all) and runs osv-scanner once on those copies, under what is left of the
  gate's time limit. If a base copy had packages, the gate is
  could-not-run, reason `lockfile-emptied`, naming the file and the base
  count, even when the head also blocked. A deleted or moved file is
  cleared only by a populated replacement lockfile in the same directory
  that is new in the pull request and is not a requirements file (an
  npm-to-pnpm migration, for example); a lockfile the base already had
  there, such as a Cargo.lock, does not count. The check fails closed, with
  reason `lockfile-emptied-unverified`: a base run that fails or prints no
  package count, an unreadable base copy, and a head run whose stderr has no
  package count for a handed lockfile, which is what a verbosity option in
  the policy's osv-scanner options causes (remove it; conductor does not
  edit it). A base run past the limit is `timed-out`. Plain runs are
  unchanged, and requirements files are not yet checked. (Audit 2026-10-18
  N1.)

  **The consumer cost.** A pull request that empties a lockfile the base
  had packages in, or deletes or moves one, now exits 2 instead of passing,
  unless a populated replacement new in the pull request sits beside the
  same manifest. A policy
  that lowers osv-scanner's verbosity now makes every pull-request run of
  the vulnerabilities gate exit 2. When osv-scanner reads nothing at all
  (its exit 128) on a pull request, the gate now pays one extra osv-scanner
  run under the remaining time limit, and can time out where it passed
  before. **Remedy:** regenerate the lockfile, or add its replacement in
  the same pull request, or remove the manifest's dependencies with it. A
  lockfile that is absent on the base, or was already empty there, is
  unaffected.

- **This repository's lockfile now pins `fast-uri` 3.1.8** (through
  `ajv`), which carries a security fix over 3.1.7, so its own builds and
  CI no longer run the affected version. The published package does not
  ship that lockfile and its dependency ranges are unchanged; an install
  already resolves the newest `fast-uri` the range allows.

### Changed

- **The umbrella now installs `vault-guard` 1.12.1 and `intent-guard`
  1.10.1 by default, up from 1.12.0 and 1.10.0.** Both are patch releases
  published with provenance; `dep-guard` stays at 0.15.0. **The consumer
  cost.** The action tag now ships conductor 0.12.0, so an explicit
  `conductor-version: 0.11.0` (or any lower version) is refused on pull
  requests once this tag ships; remove the input or raise it. On a pull
  request an explicit `vault-guard-version` below 1.12.1 or
  `intent-guard-version` below 1.10.1 is refused too, so a workflow that
  pins the previous patch must raise or remove the pin when it moves to
  this tag. Workflows that leave the inputs unset take the new defaults.

### Fixed

- **SARIF from a gitleaks finding with an end column of 0 was
  schema-invalid, since about 2026-09-26.** gitleaks 8.30.1 reports
  `"EndColumn": 0` on its private-key rule over a PEM file, one of its
  commonest hits, and conductor copied it into `region.endColumn`, which
  SARIF 2.1.0 requires to be at least 1. `github/codeql-action/upload-sarif`,
  which the README recipe feeds, refuses an invalid file, so code scanning
  broke for the whole run. A gitleaks line or column below 1 now becomes 1, and the
  end column is kept only when it is an integer of at least 1, not before the
  start column, on a finding that starts and ends on one line; otherwise it
  is left out, which SARIF reads as the end of the line. No finding is
  added or removed. (Audit 2026-10-18 B1.)

- **A gate whose version is not the action's pin now warns wherever it was
  found, not only on PATH.** On a push run a repository's own devDependency
  on a gate in `node_modules/.bin` outranks the action's global install, by
  design, and the warning fired only for a PATH binary, so a repository with
  stale gate devDependencies ran them with nothing said. The skew is now
  printed on the job log line for every resolution source, as a
  `! conductor/version-skew` line in the gate block of the text report (and
  so in the pull request comment), as a note-level `conductor/version-skew`
  notification in SARIF, and in GitHub Actions as a `::warning::` annotation
  and a step-summary line. Which binary runs, the exit code and the verdict
  token are unchanged. **In the next minor release the Action will make a
  version skew a could-not-run** (exit 2), so this release is the one release
  of warning: bump or remove a gate devDependency that differs from the pin.
  (Intent-guard audit 2026-10-18 MB3.)

- **"gate said" for an osv-scanner that could not run now quotes its
  error.** osv-scanner 2.4.0 always prints its filesystem walk banner first,
  so every osv could-not-run quoted "Starting filesystem walk for root: /".
  Its progress lines are now skipped, and the extraction error is quoted.
  (Audit 2026-10-18 N4.)

- **A tracked `Gopkg.lock` is named in the unread-manifests note.**
  osv-scanner 2.4.0 has no extractor for it, so it was neither handed over
  nor named. (Audit 2026-10-18 N8.)

- The per-gate rollup count over grouped osv-scanner lines is now pinned by
  a test; the behaviour is unchanged. (Audit 2026-10-18 N2.)

- The dates of 0.11.0 and 0.11.1 below were swapped and are corrected.
  (Audit 2026-10-18 N5.)

## [0.11.1] - 2026-10-18

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.11.0 on npm and the action's
`conductor-version` default stays `0.11.0`.

### Changed

- **The umbrella now installs `vault-guard` 1.12.0 by default, up from
  1.11.0.** vault-guard 1.12.0 lowers to low a key-shaped match that is
  entirely base64, sits strictly inside a base64 run of 1024 or more
  characters, and whose run decodes to the binary format its declared media
  type names (or to a PNG or JPEG header for a run with no data: prefix). It
  also shows five or more matches of one rule in one column of a data file as
  one grouped finding in the text output. No finding is removed, fingerprints
  and baselines are unchanged, and every match stays in JSON and SARIF. JSON
  `results[].file` and text paths are now relative to the scan root. The
  `TAG_VAULT_GUARD_*` constants in `action.yml` move in lockstep with the
  default, since those constants are what the pull-request backward-pin rule
  measures a pin against; the vault-guard pull-request-mode floor
  (`TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts`) stays at 1.9.1.

  **What can newly turn a run green.** Under the default gate (medium), and
  under fail-on high or critical, a demoted finding no longer blocks. Under
  fail-on low it still blocks. **The consumer cost.** On a pull request, an
  explicit `vault-guard-version` below `1.12.0` is refused; remove the input
  or raise it. Outside a pull request an explicit pin is unaffected. To hold
  back, stay on the previous action tag, v0.11.0.

- **The umbrella now installs `dep-guard` 0.15.0 by default, up from
  0.14.0.** dep-guard 0.15.0 makes a manifest that does not parse fatal
  (exit 2) in more positions on every side and scan prefix, whatever
  `ignorePaths` says: a `pyproject.toml`, `Pipfile` or `uv.toml` beside a
  Python or npm-family lockfile or named by a uv workspace's `members`, a
  Python manifest under a skipped directory name beside a Python lockfile,
  and the target of a `file:`, `link:` or `portal:` dependency. It lists every
  such manifest in one error instead of the first only, and adds `notParsed`
  counts to the JSON ecosystem summaries. No verdict is loosened. The
  `TAG_DEP_GUARD_*` constants in `action.yml` move in lockstep with the
  default, since those constants are what the pull-request backward-pin rule
  measures a pin against; the dep-guard pull-request-mode floor
  (`TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts`) stays at 0.10.1.

  **What can newly turn a run red.** A repository that is green today and
  carries a deliberately broken manifest in one of those positions can newly
  exit 2. Fix the file it names. **The consumer cost.** On a pull request, an
  explicit `dep-guard-version` below `0.15.0` is refused; remove the input or
  raise it. Outside a pull request an explicit pin is unaffected. To hold
  back, stay on the previous action tag, v0.11.0.

## [0.11.0] - 2026-10-17

**A minor release.** The intent gate's branch-name spec match moves to whole
words, a tie is reported instead of guessed, and a weak match says so; the
gate defaults move to dep-guard 0.14.0 and intent-guard 1.10.0 (both
published 2026-10-17 with provenance). dep-guard 0.14.0 adds per-ecosystem
coverage lines, collapses the install-script findings on a wholly new npm
lockfile into one, and lets ignorePaths from the base drop an unparseable
fixture manifest. intent-guard 1.10.0 reads whole paragraphs and labelled spec
sections and stops counting a file name alone as drift, so what blocks changes.

**Consumer cost.** The action tag now ships conductor 0.11.0, so an explicit
`conductor-version: 0.10.0` (or any lower version) is refused on pull requests
once this tag ships; remove the input or raise it. Workflows that leave the
inputs unset take the new defaults. Because intent-guard 1.10.0 changes what
counts as drift, a pull request that passed before can newly block, and one
that blocked on a file name alone can newly pass. On a pull request an
explicit gate pin below the new defaults is refused too, so the way to hold
back is to stay on the previous action tag. Existing branch-to-spec bindings
can change: a branch that matched a spec only inside a word, a branch made
only of short or common words, and a branch that two specs match equally no
longer choose a spec. To keep a binding, rename the branch after the spec, or
pin the spec with a Spec: line in the pull request body or with --spec.

### Changed

- **The intent gate's branch-name spec match is on whole words, not
  substrings.** A spec under docs/superpowers/specs is chosen for a
  branch only when one name's words appear, in order and together, in
  the other's, and at least one shared word has three or more
  characters, a letter, and is not a common branch word. Before this a
  branch called pr could be bound to any spec with "pr" inside a word,
  and the run reported that spec's verdict as the intent gate's. This is
  a behaviour change: a branch that matched only inside a word (pr in
  prepare, widget in widgets), a branch made only of short or common
  words (fix/pr, wip), and a branch that two specs match equally no
  longer choose a spec, and the report says so, including, for this
  release, which spec 0.10.0 would have chosen. To keep a binding, add
  a "Spec: <path>" line to the pull request body or name the branch
  after the spec. A repository that wants one contract whatever the
  branch is called should freeze a native contract on the base branch,
  which outranks every other source. Measured against the merged pull
  request branch names of the four public guard repositories and their
  current spec listings (tests/fixtures/intent-spec-selection-baseline.json),
  the one binding found is unchanged; three of the four carry no
  docs/superpowers/specs directory, so that measurement is thin.
- **A tie is reported, never guessed.** Two specs that match a branch
  equally are both named, and the gate is skipped as
  intent-guard/spec-ambiguous: advisory, like a branch with no spec, and
  never in the exit code. Previously the longer stem won.

### Added

- **A weak match says so.** A spec chosen on one shared word, or on word
  length alone, is still used, and the report says the match is weak in
  the intent gate's block, the --verbose block, an
  intent-guard/spec-weak-match SARIF note and the Action's step summary,
  with how to pin it. Its verdict and enforcement are unchanged.
- **The spec-ambiguous skip.** A third reason a skipped intent gate can
  carry, beside no-contract and contract-waived, with its own SARIF
  notification id (intent-guard/spec-ambiguous) whose details list every
  tied spec, and its own wording on the skipped line and the verdict.

## [0.10.0] - 2026-10-17

**A minor release.** The per-gate time limit, readable osv-scanner and
gitleaks lines with a capped report, the `dependency_groups` verdict fix and
a safer release pipeline ship together, and the gate defaults move to
vault-guard 1.11.0 and dep-guard 0.13.0 (both published 2026-10-17).

**Consumer cost.** The action tag now ships conductor 0.10.0, so an explicit
`conductor-version: 0.9.0` (or any lower version) is refused on pull requests
once this tag ships; remove the input or raise it. Workflows that leave the
inputs unset take the new defaults. vault-guard 1.11.0 can newly find, or
stop skipping, things, so adopters may see new secrets findings. dep-guard
0.13.0 adds Python name checks that can newly block a run on a PyPI 404.
On a pull request an explicit gate pin below the new defaults is refused too,
so the way to hold back is to stay on the previous action tag.

### Security

- **The release workflow keeps the npm publish token out of the job that
  installs dependencies.** It now installs, builds, tests and packs in a job
  with no publish token, then publishes the packed tarball from a separate
  job that holds the token and does not install this repository's
  dependencies. The scope is the token only: the tarball is still built
  where dependency install scripts run, so the split does not by itself
  guarantee the integrity of what was built.

### Added

- **A per-gate time limit in the policy file.** `timeout-seconds`, beside
  `enforce` on any gate, sets how long conductor lets that gate run before
  stopping it: a whole number of seconds from 10 to 21600. Without it each
  gate keeps the limit it had: 120 seconds for dep-guard, vault-guard and
  intent-guard, 600 for gitleaks, 300 for osv-scanner. On a pull request the
  value is read from the base branch's policy, so a pull request cannot
  change its own limit. Older conductor versions reject the key and exit 2,
  so move the Action first.
- **A gate stopped at its limit is reported as `timed-out`**, with the limit,
  how long it ran, where the limit came from, and what to do about it. It is
  still could-not-run, exit 2 when the gate is enforced. Every spawn of a
  gate gets the full limit. The limit is a SIGTERM deadline: a gate that
  ignores SIGTERM is waited for, and a gate's own child processes are not
  stopped with it.
- **`conductor init` on an existing policy names the gate roles the file
  has no entry for**, with the two lines that add each one. The file is
  still never rewritten.
- **`conductor init` adds `.guardrails/` to `.gitignore`** when git does not
  already ignore the manifest: appended to the end of an existing file
  (every other line is left as it is) or written as a new file, and said in
  the output. A `.gitignore` that is a symbolic link or not a regular file is
  left alone and the line to add is printed instead. `--revert` does not
  remove the line.
- **`conductor init --hook` recognises husky on a fresh clone.** husky
  declared in `package.json` (a `husky` dependency or devDependency, or a
  `prepare` script that runs husky) or a tracked `.husky/` directory, with
  `core.hooksPath` not yet set, now targets the tracked `.husky/pre-commit`
  instead of `.git/hooks/pre-commit`, which husky's install would bypass,
  and says the install still has to run. Any `core.hooksPath` that is set,
  `.git/hooks` included, is left alone. The prepare script must run husky as
  a command (`husky`, `husky install`, `is-ci || husky`, `npx husky`); the
  word inside another name (`no-husky`, `echo skip husky`) does not count.

### Known open

- **gitleaks' own `--timeout` (`options.timeout`) hides what it found before
  its deadline.** When it fires gitleaks exits 1 whether or not it found a
  leak, so the gate is could-not-run, and leaks found before the deadline
  are never shown as findings; only the echoed gitleaks log line ("N leaks
  found in partial scan") mentions them.
- **A real full-history scan stopped at the policy limit is checked only
  locally.** That test needs a repository large enough to outlive a real
  10 second limit, so it runs only against a local gitleaks with
  `CONDUCTOR_REAL_GITLEAKS_SLOW=1` set; CI runs the stubbed timeout tests.
- **husky with a custom hooks directory is not followed.** The fresh-clone
  redirect always targets `.husky/pre-commit`. A `prepare` script that
  installs husky into another directory (`husky install .config/husky`, or
  husky 9's `husky .config/husky`) leaves the written hook where husky will
  not run it; run the install first and re-run `conductor init --hook`.
- **An osv-scanner.toml reason shaped like a suppression line is still
  read.** Control bytes are stripped and only an advisory-id-shaped id is
  read, but a forged line made of printable text adds a plain id to the
  `suppressed-by-osv-scanner.toml` fact. It is display only, authored by
  whoever edits that file, and feeds no count, verdict or exit.

### Changed

- **A timeout is no longer labelled `spawn-failed`.** Tooling that matched
  `could-not-run (spawn-failed)` for a timeout sees `could-not-run
  (timed-out)`. Every other spawn failure keeps `spawn-failed`.
- **A version probe that times out is `timed-out`**, not
  `trust-base-unverified` on a pull request, and a local run no longer goes
  on to run that gate with its version unknown. An intent-gate preparation
  step that times out is `timed-out`, not `preparation-failed`.
- **`timeout-seconds` under `options` is refused on every gate, and
  `timeout` under `options` is refused on every gate but gitleaks.** None of
  those tools accepts the flag, so no working policy is affected; a run with
  either key already could not run. On gitleaks `options.timeout` is
  gitleaks' own `--timeout` and is still passed through, with a note that it
  is not conductor's limit.
- **"gate said" quotes the cause rather than the first line.** For a gate
  that could not run, the quoted reason now skips informational lines (a
  `note:` block, git's rename-detection warnings as gitleaks logs them) and
  prefers the line a gate marks as the failure (INCOMPLETE, or an ERR log
  line). Reporting only: no verdict or exit code changes.
- **osv-scanner findings are easier to read.** Each line shows
  `package@installed-version`, the fixed version or `no fix listed`, and `dev`
  when osv-scanner marks the package a dev dependency. One advisory on one
  installed package in several lockfiles is one line ("N lockfiles"), with
  the lockfiles listed under `--verbose`. The finding count, SARIF and the
  exit code still have one finding per lockfile.
- **osv-scanner.toml suppressions are counted.** The vulnerabilities gate's
  `suppressed` number was always 0; it is now osv-scanner's own count from
  its "Filtered N vulnerabilities" line (once per advisory per lockfile),
  and the ids and reasons are listed. osv-scanner reports no expiry, so none
  is shown. osv-scanner prints a reason verbatim, control bytes included, so
  only an id-shaped id is read and every id and reason is cut to printable
  ASCII; a count that is not a safe integer is ignored. `sources-with-findings` now counts the lockfiles that findings
  name, so a lockfile with only a licence or deprecation verdict is not
  counted.
- **gitleaks findings show the short commit and the fingerprint** (the
  value `.gitleaksignore` takes), and the commits a duplicate was folded
  from. The run fact `entries` is now `entries-raw` (records in gitleaks'
  report) and `entries-distinct` (findings after the merge collapse), in the
  text report and in SARIF `properties.details`. Two records from different
  commits that agree on rule, file, columns and entropy but not line (a merge
  reporting a moved line again) are both kept and each names the other as
  possibly the same secret.
- **Long reports are capped per gate.** Without `--verbose`, a gate prints
  its first 20 findings (blocking first) and one line saying how many more
  there are. Every count, the verdict, the token and SARIF still include all
  of them.
- **A gate that could not run prints its reason and its stderr once.** The
  umbrella's own finding under it no longer repeats both; SARIF keeps the
  full message.
- **A refused trust base on a terminal prints the refusal once**, with one
  line per gate in the report and one line on stderr. A file, a pipe, the
  `--text-report` copy and a job log are unchanged.
- **A dep-guard run whose online lookups hit its deadline says so** on the
  one-line clean summary and on its job-log line, read from dep-guard's own
  `online-deadline-exceeded` diagnostic. Still exit 0.
- **`conductor init` warns harder about external gates.** An external gate
  (gitleaks, osv-scanner) is still enabled only when its binary is found;
  the policy file now carries a comment under it saying CI must install it,
  and the printed note is a WARNING naming the `conductor/gate-missing`
  result a run without it gets.

### Fixed

- **A dev dependency no longer blocks a present-on-base run on its own.**
  osv-scanner 2.4.0 writes `dependency_groups` (for example `["dev"]`) on a
  dev dependency, and the vulnerabilities gate counted that key as a verdict
  that is not an advisory, so a compared run under `present-on-base: report`
  still blocked when every advisory was already on the base. It fails closed
  by over-blocking, and has since the key set was written. VERDICT CHANGE: a
  compared run where every finding is present-on-base under report, and
  whose only non-advisory verdict was `dependency_groups`, moves from exit 1
  to exit 0; any real non-advisory verdict (a licence or deprecation
  verdict) still blocks.

## [0.9.0] - 2026-10-14

**A minor release.** Ecosystem coverage for the vulnerabilities gate and its
comparison with the base branch ship together: coverage alone would turn a
Python or Go backlog from a false "nothing to scan" into a red on every pull
request, and the comparison is what lets those repositories enforce on new
advisories from their first pull request.

### Security

- **The action puts the gate install on `PATH` only after the signature
  audit passes.** The write used to come before the audit, on the claim that
  it granted nothing because the gates step does not run after a failed
  install. The pull request comment steps run `if: always()`, though, so on
  a failed audit they ran with the unverified packages' bins ahead of the
  system's own, and the post step holds the job token. npm links a
  package's bins even under `--ignore-scripts`, so a tampered gate package
  declaring a bin named `node` or `gh` would have run with that token. The
  post step now also runs `node` and `gh` by absolute paths that a new
  first step, "Resolve node and gh for the comment step", resolves before
  anything is installed. Nothing changes for a run whose audit passes. A
  runner with no `node` or `gh` on `PATH` when the action starts gets a
  warning and no comment, as it effectively did before.

### Fixed

- **A lockfile emptied beside another lockfile is named.** A pull request
  that rewrote one lockfile to `{}` while another was present got
  `lockfiles 2 (...)` with the emptied file listed as scanned, no note, and
  every advisory it carried gone; only a sole emptied lockfile was named.
  The vulnerabilities gate now reads osv-scanner's own per-file package
  count and names each handed file it read no packages from in a
  `conductor/lockfiles-empty` note, and the `lockfiles` line marks it
  `[no packages read]`. The verdict over the other files is unchanged. The
  count is the line osv-scanner prints at its default verbosity, so a policy
  that lowers its verbosity turns the naming off.
- **Lockfile formats osv-scanner reads are now handed to it.** `mix.lock`,
  `pubspec.lock`, `Package.resolved`, `conan.lock`, `renv.lock`,
  `packages.config`, `buildscript-gradle.lockfile`, `gems.locked`,
  `pylock.toml`, `cabal.project.freeze`, `stack.yaml.lock`, and
  `verification-metadata.xml` inside a `gradle` directory were neither
  scanned nor named; a repository whose only lockfile was one of them got
  "nothing to scan". Each was measured against osv-scanner 2.4.0. **This can
  newly turn a run red**: an Elixir, Dart, Swift, C/C++, R, .NET, Gradle,
  Ruby, Python or Haskell repository with a known advisory in one of these
  files now blocks on it, and on a pull request the base comparison labels
  advisories already on the base the same way as for every other lockfile.
  `Podfile.lock` and `deno.lock`, which osv-scanner 2.4.0 rejects, are named
  in the not-handed note along with `mix.exs` and `pubspec.yaml`. That note
  is now written whenever a tracked manifest was not handed over, also when
  other lockfiles were (as a `conductor/manifests-not-handed` run note);
  before, it appeared only when nothing at all was handed over.
- **The verdict token is `nothing-checked`, not `pass`, when every gate
  that ran checked nothing**: the vulnerabilities gate with no lockfile it
  reads, or whose every lockfile parsed to no packages (a sole lockfile
  rewritten to `{}`), or the intent gate with no contract to check against.
  The vulnerabilities line then also carries `packages-read 0`. The verdict
  sentence says "nothing was checked" in that state too. The exit code is
  unchanged (0). A workflow that reads the Action's `verdict` output and
  treats only `pass` as clean will now see `nothing-checked` for such a run,
  which is the point.

### Changed

- **The vulnerabilities gate no longer says "no tracked lockfile; treated
  as clean".** With nothing to scan it now says that nothing was scanned and
  that the verdict is clean because there was nothing to read, and names the
  tracked manifests that were not handed to osv-scanner (`pyproject.toml`,
  `go.sum`, a requirements file the pin check left out, `Dockerfile`,
  compose files, workflows and similar; vendor and testdata directories are
  skipped). A `go.mod` or a pinned requirements file is handed over (see
  Added) and is never on that list. It
  makes no claim about what other gates read. The verdict and exit code are
  unchanged.
- **The exit 0 verdict no longer says "every enabled gate ran and none
  blocked" when a gate was deferred, left out by `--gate`, skipped, had
  nothing to scan, or (intent) ran with no contract to check against.** It says no gate blocked and names what was not checked.
- **The exit 1 verdict counts gates that blocked.** "N blocking finding(s)
  across M gate(s)" counted enforced gates; it now reads "N blocking
  finding(s) in K of M enforced gate(s)".
- **Gates switched off with `enabled: false` are listed** in the full report
  and on the one-line clean summary, as a new optional `disabled` list on the
  run result.
- **`conductor init` writes `require-frozen: false` under the intent gate's
  `options` when it writes `enforce: false`**, so a full run with no contract
  does not print a blocking critical finding. It also writes the `options`
  comment per gate: gitleaks and osv-scanner no longer get a `fail-on`
  example, since neither has a severity floor, and point at `.gitleaks.toml`
  and `osv-scanner.toml` instead.

### Documentation

- An "Adoption ramp" section in the README: advisory first, each gate's own
  baseline or config file, a `.gitleaksignore` recipe for an old history
  finding, and the switch to enforce.
### Added

- **What can newly turn a run red.** The vulnerabilities gate now hands
  osv-scanner go.mod, poetry.lock, Pipfile.lock, uv.lock, pdm.lock,
  Cargo.lock, Gemfile.lock, composer.lock, gradle.lockfile,
  packages.lock.json and requirements files whose every requirement is
  pinned with `==`, as well as the npm-family lockfiles it read before. A
  Go, Python, Rust, Ruby, PHP, Java or .NET repository that used to get
  "nothing to scan" now gets real results, and a known advisory there
  blocks. A requirements file with an unpinned requirement is not scanned
  and is named in the report with the line that stopped it. Requirements
  files are scanned with osv-scanner's `--no-resolve`: direct requirements
  only, as written, with no lookup of transitive packages, because without a
  lockfile any transitive version would be the registry's latest rather than
  the one installed. The report says so per file. An `options.no-resolve`
  key in the policy is not passed on runs that scan a requirements file; a
  note says so. Lockfiles are scanned as before.
- **The base comparison.** On a pull-request run whose vulnerabilities scan
  blocked, osv-scanner also scans the base branch copies of the lockfiles
  that carry findings, and labels each finding `introduced` or
  `present-on-base` in the text report, in SARIF (`baselineState` `new` or
  `unchanged`) and on a base comparison line. A new gate-level policy key,
  `present-on-base: block | report` on the vulnerabilities gate only,
  decides whether present-on-base findings block. `conductor init` writes
  `report`. On a pull-request run osv-scanner is also handed
  `--no-call-analysis=all` on both runs unless the policy names a
  call-analysis key.

### The consumer cost

A policy written before this release has no `present-on-base` key, so it
blocks on every known vulnerability, including ones already on the base
branch: no policy is loosened by the upgrade. A repository with a backlog in
a newly scanned ecosystem sees every pull request blocked until it fixes the
backlog, ignores advisories in osv-scanner.toml on the base branch, or adds
`present-on-base: report` under the vulnerabilities gate on the base branch,
after which only advisories a pull request introduces block. Move the action
to this release first: older conductor versions reject the key and exit 2.
A renamed or moved lockfile, and a partial upgrade still inside an
advisory's range, count as introduced. So does every advisory in a
requirements file that a pull request pins for the first time: under
`report`, that good-hygiene pull request is blocked once on the file's whole
backlog. Land the pin with the action in advisory mode, or ignore the
specific advisories in osv-scanner.toml on the base branch first. Deleting a
requirements file, or renaming it to a name the gate does not match, drops
it with a note rather than a block. A pull request that changes a lockfile
may run osv-scanner twice. When `present-on-base: report` leaves known
advisories unblocked, the report and the job summary both say
`present-on-base: N reported, not blocking`.

On pull requests osv-scanner's call analysis is off (`--no-call-analysis=all`
on both runs, unless the policy names `call-analysis` or `no-call-analysis`).
For a Go repository, advisories osv-scanner would otherwise hide as
unreachable now appear, and a local run (call analysis on, when a Go
toolchain is present) can pass while the same tree's pull-request run
blocks. Existing npm adopters are unaffected: npm has no call analysis, and
Go was not scanned before.

## [0.8.2] - 2026-10-07

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.8.1 on npm and the action's
`conductor-version` default stays `0.8.1`.

### Changed

- **The umbrella now installs `dep-guard` 0.11.1 by default, up from
  0.10.1.** dep-guard 0.11.1 resolves manifests and lockfiles below the
  repository root (a `frontend/` plus `backend/` layout with nothing at the
  root, a `dashboard/package.json` beside its own `pnpm-lock.yaml`), judges
  lockfile coverage per directory, and names the lockfile a finding is
  about. It replaces 0.11.0, which was withdrawn and deprecated on npm the
  same day it shipped: its skip list dropped workspace members and lockfiles
  under build, dist, vendor and venv names, and its pyproject reader was
  broken. The umbrella never shipped 0.11.0; this release moves straight
  from 0.10.1 to 0.11.1. The `TAG_DEP_GUARD_*` constants in `action.yml`
  move in lockstep with the default, since those constants are what the
  pull-request backward-pin rule measures a pin against. The dep-guard
  pull-request-mode floor (`TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts`)
  stays at 0.10.1: a locally installed 0.10.1 still runs. `vault-guard-version`
  stays at `1.9.1`, `intent-guard-version` at `1.8.1` and `conductor-version`
  at `0.8.1`.

  **What can newly turn a run red.** dep-guard 0.11.1 reads manifests it
  used to ignore, so a repository whose only manifests sit below the root
  gets dependency findings for the first time, and a deleted lockfile below
  the root is a `lockfile-downgrade` (exit 2) when its manifest still
  declares dependencies, with a root lockfile not standing in for it. See
  dep-guard's own 0.11.1 changelog for the full list and the new note codes.

  **The consumer cost.** On a pull request, the backward-pin rule now
  refuses `dep-guard-version` below `0.11.1`, which includes `0.10.1` and
  the withdrawn `0.11.0`. A workflow carrying that line pinned explicitly to
  the old default is refused rather than run. The migration is to remove
  the input, whose default is the version this tag ships, or to raise it to
  `0.11.1` or newer. Outside a pull request an explicit pin is unaffected.

## [0.8.1] - 2026-10-04

**A patch package release that can turn a green run red.**
`@vaultcompass/conductor` moves to 0.8.1 on npm and the action's
`conductor-version` default moves to `0.8.1` in lockstep. The three gate
defaults move too: intent-guard 1.8.1, dep-guard 0.10.1 and vault-guard
1.9.1. Each of those is itself a patch release that can turn a run red.

### What can newly turn a run red, and how to clear each

- **A pull-request job in GitHub Actions with no `--trust-base` is
  could-not-run (exit 2)** when `GITHUB_BASE_REF` is set, a pre-commit hook
  run inside such a job included. Clear it by using the Action, which always
  passes a trust base, by passing `--trust-base
  refs/remotes/origin/<base branch>` yourself (with `fetch-depth: 0`), or by
  not running the hook in CI. Outside Actions this prints one notice and the
  run goes on.
- **A family gate older than its pull-request-mode minimum is could-not-run
  on a pull-request run**, enforced whatever the policy says, instead of
  running without `--trust-base`. The minimums are intent-guard 1.8.1,
  vault-guard 1.9.1 and dep-guard 0.10.1, the versions this release's action
  defaults install. Clear it by installing the named minimum or newer, or by
  removing an explicit older version pin (a `*-guard-version` input, or an
  older copy earlier on PATH). Runs without a trust base are unchanged.
- **The action's four version inputs below this tag's defaults are refused
  on a pull request**, as before, and the defaults now end in patch 1, so an
  explicit `conductor-version: 0.8.0`, `dep-guard-version: 0.10.0`,
  `vault-guard-version: 1.9.0` or `intent-guard-version: 1.8.0` kept while
  moving the action to this tag is refused before any gate runs. Remove the
  input, or raise it to this tag's default or newer.
- **A control file that is a symbolic link on the base is could-not-run.** A
  base `.guardrails.yaml`, intent contract, or external-tool config, ignore
  file or extended file that is a symlink, a directory, a submodule or a
  missing object at the base ref, or that sits below a symlinked or
  submodule directory there, stops the run with git's reason. Clear it by
  making that path a regular file on the base branch. The pull request that
  does so is judged against the same base, so it has to be merged by someone
  allowed to merge without this check passing.
- **PATH is cleaned on a pull-request run.** Empty and relative PATH entries
  are removed, with one notice naming them, and conductor runs the first git
  on PATH that is outside the repository's work tree. A gate found only
  through a removed entry is now reported missing; clear it with an absolute
  PATH entry or an absolute `command:`. With no git outside the repository on
  PATH the run is could-not-run; clear it by putting git's own directory on
  PATH as an absolute entry. On POSIX every gate also finds conductor's
  pinned git first on PATH, through a private directory outside the
  repository that holds only that git and is removed when the run ends; a
  system temporary directory inside the repository, or one where that
  directory cannot be made, is could-not-run, cleared by setting TMPDIR to a
  writable directory outside the repository. On Windows the PATH cleaning
  and the git pin apply, no private directory is made, and the gates look git
  up through the cleaned PATH. Runs without a trust base are unchanged.
- **git 2.31 or later when gitleaks runs on a pull-request run.** conductor
  hands gitleaks `git log --diff-merges=first-parent`, which arrived in git
  2.31. An older git, or one whose version cannot be read, is a named
  could-not-run for that gate before it is spawned. Clear it by upgrading git.
- **Paths an intent gate older than 1.8.1 cannot be handed.** On a
  pull-request run such a gate no longer runs at all (see the minimums
  above). On a run without a trust base that names `--base`, a change set
  with a comma, a backslash or edge whitespace in a path, or in which every
  path starts with "-", is could-not-run for a native contract on
  intent-guard below 1.8.1; clear it by upgrading intent-guard to 1.8.1,
  which reads the change set from git itself. For an imported contract, on
  any version, the change set can only be handed over as a list; clear it by
  freezing the contract and committing it to the base branch, with
  intent-guard 1.8.1 or later.
- **The intent contract is taken from the base ref on a pull-request run,
  `--spec` included.** When the base has a frozen contract it is used even if
  the pull request edits or deletes it, or passes `--spec`, and every
  intent-guard that can run on such a run judges that edit against the base
  copy. Clear a contract change by landing it on the base branch first;
  retiring or replacing a frozen contract through a judged pull request needs
  an administrator (see the README). When the base has none, nothing in the
  pull request becomes the contract: a spec on the base is imported from its
  base copy (so `--spec` must be a plain path inside the repository that the
  base carries), and otherwise the gate is skipped with "No contract on the
  base" (exit 0). A contract or spec the pull request adds is reported as a
  proposal, so a first adoption merges and is judged from the next pull
  request.
- **A trust base on its own makes the run pull-request shaped.** With
  `--trust-base` and no `--base` or `GITHUB_BASE_REF` (merge_group,
  workflow_dispatch, a CLI run), the intent gate now judges the branch
  change set since the trust base. A change outside its budget now blocks
  there. Clear it as on any pull request: keep the change inside the
  contract, or land the contract change on the base branch first.
- **A moved submodule pointer counts against the intent budget** even where
  `.gitmodules` says `ignore = all`. Clear it by keeping the pointer move
  inside the contract, as any other changed path.
- **A specs or plans directory linked out of the repository**, on a run
  WITHOUT a trust base, is could-not-run at the spec step. Clear it by
  replacing the link with the directory itself, or by naming the spec with
  `--spec`. On a pull-request run nothing in the working tree is followed:
  the spec and plan are read from the base ref, a spec named by `--spec` or a
  `Spec:` line under a directory that is a symbolic link on the base is
  could-not-run at the spec step with git's reason (clear it by committing
  the directory itself to the base branch), and the branch-name convention
  finds no spec or plan inside such a directory.
- **`conductor init` and `--revert` refuse a `.guardrails` directory or
  manifest that is a symlink out of the checkout** (exit 2, nothing
  written). Clear it by replacing the link with a real directory.
- **conductor sets `GIT_NO_REPLACE_OBJECTS` on every git call it makes**,
  hook runs included, and on gitleaks' history scan. A repository that uses
  `git replace` to change what its history looks like is judged on the
  original objects. There is no setting to turn this off.

### Moving to vault-guard 1.9.1 under conductor

- A file the secrets gate cannot scan (unreadable, over 32 MiB, over its
  per-file time budget, or tracked but missing on disk in pull-request mode)
  makes vault-guard exit 2, which conductor reports as could-not-run (exit 2
  for an enforced gate). Clear it by fixing the file or declaring it in
  `ignore.paths` in `.vault-guard.json`; vault-guard's stderr prints the
  exact entry.
- On a pull request vault-guard reads `.vault-guard.json` from the base, so
  the `ignore.paths` entry must be merged in its OWN pull request before the
  pin moves to 1.9.1. A pull request that adds the entry and moves the pin
  together only proposes the entry, and is judged without it.
- `--advisory` (the Action's `advisory` input) does not soften exit 2: it
  turns a blocking result (exit 1) into exit 0 and leaves could-not-run
  alone.
- On a pull request an explicit `vault-guard-version` input older than this
  action's default (1.9.1) is refused before any gate runs, as for the other
  three version inputs. Remove the input, or set it to 1.9.1 or newer.

### Moving to dep-guard 0.10.1 under conductor

- dep-guard 0.10.1 refuses a pull request whose lockfile set loses what it
  reads (`lockfile-downgrade`, exit 2): a new or changed root lockfile it
  does not read beside one it does, or every read lockfile removed while a
  manifest declares dependencies. Clear it by adding the entries the message
  prints to `acknowledgedLockfiles` in `.dep-guard.json` on the base branch,
  by deleting the stale lockfile in the pull request, or by an administrator
  merge after reviewing the lockfile by hand.
- dep-guard 0.10.0 and earlier reject a config containing the
  `acknowledgedLockfiles` key, so add it only after the pin has moved to
  0.10.1 everywhere conductor runs dep-guard (the Action, a pre-commit hook,
  a devDependency).

### Fixed

- A changed path with a comma, a backslash, edge whitespace or a leading
  "-" is judged through intent-guard's own `--base` for a native contract
  on intent-guard 1.8.1 or later. Below that, a leading "-" is handled by
  ordering the path list, and the remaining refusals now say to upgrade
  the gate, or, for an imported contract, to freeze the contract on the
  base branch.
- A proposal line for an external tool's config now says the neutral
  stand-in was used when the base carries no copy, instead of naming a base
  copy that does not exist.
- When the base's frozen contract outranks `--spec`, the report says so in
  one line.

### Reporting and wording

- `conductor run` now writes one plain line per gate to stderr on every run,
  naming the gate, the version it ran, its outcome (ok, findings with a count,
  could-not-run, missing, or skipped with the reason) and its exit code, so the
  job log says which gate did what without opening a report. stdout is
  unchanged.
- A gate that exits with a code conductor does not read as a verdict (an exit 2)
  now has the first line it printed on stderr, or a `reason` field in its JSON,
  carried into the report and the log line as `gate said: "..."`, cut to 160
  ASCII characters, with double quotes replaced and workflow-command markers
  broken up. Each raw stderr line in the report is cleaned the same way
  (control characters become spaces). It never changes the outcome or the exit
  code.
- A failed npm signature audit of the gate packages now says in the job error
  and in the pull request comment which audit ran (`npm audit signatures`, over
  the installed gate packages and their dependencies), that npm's output is the
  reason, and what to do next: this step already retried once, so re-run the
  job once, and treat a repeat as real. Wording only; the audit, the single
  retry and the exit status are unchanged.
- When a gate resolved from PATH reports a version other than the one the
  action pinned, the job log now carries a warning naming both versions and
  where the binary was found. The action hands its three gate pins to conductor
  as CONDUCTOR_EXPECTED_DEP_GUARD_VERSION, CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION
  and CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION for this and nothing else. A
  warning only: resolution, the gate that ran and the exit code are unchanged.
- conductor now runs its own gates on its own pull requests: a new
  `self-check.yml` workflow runs this repository's action from the checkout
  (`uses: ./`) in advisory mode with `fetch-depth: 0`, `persist-credentials:
  false`, a read-only token and no secrets. It runs the published conductor
  version from the action's default against this repository's pull requests,
  not the pull request's own source. The repository gains a `.guardrails.yaml` (dependencies and
  secrets) for it to read from the base branch.
- The report no longer states a bare "0 control change(s) proposed" when a gate
  that was in pull-request mode could not run: it counts what the gates that
  ran proposed and names the gate whose proposals are not known. SARIF emits no
  statement about proposals for that gate. Reporting only.
- Refusal wording now leads with what happened and ends on the one fix: a pull
  request pinning a gate backward, a base branch that could not be fetched, a
  base branch missing from the checkout (intent gate), a shallow checkout for a
  history gate, and a gate older than the floor conductor speaks. Wording only.
- A gate that could not run because of conductor's own decision (a git below
  the floor, a path list it cannot pass, a PATH or private git directory
  failure, a gate below its minimum) now carries conductor's reason into its
  per-gate job log line as `conductor said: "..."`, cleaned, on one line,
  capped and quoted the same way as `gate said`. Reporting only.
- The `NOT in pull-request mode` report line and the
  `conductor/trust-base-not-passed` SARIF notification now describe the one
  case left that reaches them, an intent gate judging a contract imported
  from the base for the run, and no longer say the gate read its rules from
  the tree being judged.

## [0.8.0] - 2026-09-30

**A minor package release.** `@vaultcompass/conductor` moves to 0.8.0 on npm
and the action's `conductor-version` default moves to `0.8.0` in lockstep,
the same number the `v0.8.0` tag names. The three gate defaults move too:
intent-guard 1.8.0, dep-guard 0.10.0 and vault-guard 1.9.0.

**The consumer cost.** Read this before moving your action tag.

- History gates need `fetch-depth: 0`. Any shallow checkout, on any event, is
  now could-not-run for a history gate (gitleaks), not only on pull requests.
- Run the action in a job with no pull request code before it. The README
  example shows the shape. The action reads its trust base and its rules from
  places that code run earlier in the same job could otherwise move.
- On a pull request the job needs `permissions: contents: read`, because the
  action now fetches the base branch itself for the trust base. A failed fetch
  fails the job; conductor never runs with a stale or absent trust base.
- `nothing-checked` is a new sixth verdict token, for a run in which no gate
  ran. A workflow that tests the `verdict` output for `pass`, or that lists
  the five earlier tokens, must handle it. The exit status is unchanged.
- An explicit `conductor-version` below `0.8.0` is refused on a pull request
  after this bump, because `TAG_CONDUCTOR_MINOR` moved with the default. The
  same holds for the three gate inputs below the new defaults. Pins must move
  with the action tag: raise them, or remove the inputs to take this tag's
  own versions.
- The gate default pins moved, which brings each guard's stricter behaviour.
  dep-guard 0.10.0: a private registry must be named in `.npmrc`, and a
  lockfile format switch is refused. vault-guard 1.9.0: a key in documentation
  is no longer downgraded, and JSON paths use forward slashes. intent-guard
  1.8.0: the Stop hook needs SessionStart, or it fails closed.

### Fixed

- A base branch that advances between checkout and the action's fetch no
  longer makes a pull-request run exit 2. The private `refs/conductor/trust-base`
  is the authority and is no longer compared with `refs/remotes/origin/<base>`
  (fixed at checkout time, and the side pull-request code can move); the
  comparison is kept only for an explicit trust base, and the intent gate's
  base follows the same rule.
- The intent gate is now handed changed paths NUL-separated from git
  (`--name-only -z`), so a file name with a quote, backslash, tab or newline
  arrives intact. Before, git C-quoted it (`"secrets/a\"b.txt"`) and
  intent-guard, which refuses a backslash in a path, left every pull request
  touching such a name permanently could-not-run. A comma in a path is still
  could-not-run, naming the file.
- Security: the intent gate's base is now spelled in full as well. A tag named
  `origin/<base>` at an earlier commit used to make the gate judge only the
  last commit. On a pull request it now uses `refs/conductor/trust-base` if
  present, else `refs/remotes/origin/<base>`, refuses (exit 2) when both exist
  and disagree, and an explicit `--base` that a tag shadows is refused. A
  depth-1 checkout still fails closed, naming `fetch-depth: 0`.
- The public-hygiene guard's allowlist (CONTRIBUTING.md and the guard script)
  now exempts the two path checks only. The hashed-token scan runs on every
  tracked file, allowlisted ones included; before, a blocked name could sit in
  CONTRIBUTING.md unseen.
- Security: `--output` (default `conductor.sarif` in the checkout) and
  `--text-report` are no longer written through a symbolic link. A pull
  request could commit a symlink by that name and have the run overwrite its
  target (a hook, `.git/config`, a runner file). A link at the final path,
  dangling or not, is refused with exit 2, and the file is opened with
  O_NOFOLLOW where the platform has it. The write order is unchanged.
- The pull request comment no longer blames the registry for every
  did-not-verify state. It branches on what happened: a refusal by the
  action's own validate step (a backward pin, a trust-base input on a pull
  request) says the inputs were refused and nothing was installed; an install
  failure before the audit (npm too old to verify, npm install failing) says
  so; only a signature audit that actually failed carries the reason and the
  registry-or-sigstore-outage sentence. In every case conductor is not run.
- Every missing-gate remedy now names the scoped package
  `@vaultcompass/<product>` for dep-guard, vault-guard and intent-guard: the
  missing-gate finding, the could-not-run detail on a local run (which used to
  print no install remedy at all), and the comment `conductor init` writes
  for a gate it did not find. The unscoped dep-guard and intent-guard names
  are unclaimed on npm, so a bare "install dep-guard" could lead to a
  squatted package.
- Security: a history gate (gitleaks) in ANY shallow checkout is now
  could-not-run with reason `history-shallow`, naming `fetch-depth: 0`. This
  applies on any event (push, merge_group, a pull request, `fetch-depth: 50`),
  not only trust-base runs; under a trust base it is also enforced (exit 2)
  whatever `enforce` says, and on other runs the policy's own `enforce`
  stands. Workflows that ran gitleaks on a shallow checkout and passed will
  now report could-not-run until the checkout uses `fetch-depth: 0`. With the
  default depth of 1, `<base>..HEAD` held one grafted commit and a secret
  added then removed inside the pull request was never scanned (0 hits
  shallow against 2 full). conductor does not deepen the checkout itself.
  The README and INVARIANTS no longer say depth 1 fails closed for this.
  The gitleaks spawn also sets `GIT_NO_REPLACE_OBJECTS=1`.
- Security: the action no longer trusts `origin/<base>` as the trust base.
  A new step, "Fetch the trust base", runs only on a pull request. Exactly two
  steps hold a token, and neither runs conductor: that fetch step
  (`github.token`, to read the base branch; it moves the token into a
  non-exported variable before its first git call, so only the fetch subshell
  has it) and "Post the report" (`GH_TOKEN`, to write the pull request comment;
  it runs only the comment poster). The gates step and the new "Render the
  report" step, the only two that run conductor, have no token in their
  environment on any event (a job-level `GH_TOKEN` or `GITHUB_TOKEN` that the
  calling workflow sets is inherited by every step and is not stripped), and
  conductor is started there with
  `ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN` removed
  (a job with `id-token: write` has the runner expose them to every step).
  The comment used to be one step holding `GH_TOKEN` whose fallback path ran
  conductor with it. It fetches the base branch (forced,
  from `$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git`, the token in GIT_CONFIG_*
  environment variables and never in argv) into the private ref
  `refs/conductor/trust-base`, checks it equals the fetched commit, and
  publishes the FULL COMMIT ID, which is what conductor and every gate receive:
  never a ref name, because git resolves a name through refs/tags/ too (a
  pushed tag named `refs/conductor/trust-base` or `origin/<base>` would have
  been taken for the ref). A failed fetch, or a stale private ref that cannot be
  removed, fails the step, so conductor never runs with a stale or absent trust
  base. The CLI resolves no `refs/` name through name resolution, sees through
  `origin/main~0`-style suffixes, and accepts a commit id on a pull request only
  if it equals the private ref, or `refs/remotes/origin/<base>` only when the
  private ref does not exist. An intent gate `--base` starting with a dash is
  refused (it was option injection: `--output=/x` produced an empty change
  set), and a name with a literal `@` is no longer cut short in the ambiguity
  check.
  `url.insteadOf` and other repository git config remain covered only by the
  no-pull-request-code-before-the-action precondition.
  Two holes closed: code from the pull request that ran earlier in the job
  could move `origin/<base>`, and a tag named `origin/<base>`, which anyone
  who can push tags can create, is resolved by git before the remote-tracking
  ref, so it chose the commit the rules came from. conductor now spells every
  ref it resolves in full, refuses a short ref name that matches more than
  one kind of ref, and refuses a `refs/remotes/origin/<base>` that
  disagrees with the private ref. The fetch is depth 1 only when the checkout
  is already shallow. If the fetch fails the step fails with an error naming the
  cause (the job needs `permissions: contents: read`); only the private ref is
  ever removed, and `refs/remotes/origin/*` is never touched.
  The job now needs `contents: read`. The README example runs the action in a
  job that runs no code from the pull request, and says that package.json
  lifecycle scripts bypass "require review on .github/workflows".
- A run in which no gate ran at all (none enabled, or every one deferred,
  tree-unchanged or skipped) no longer carries the verdict token `pass`. It
  carries the new closed-set token `nothing-checked`, a SIXTH token that
  consumers will now see (docs-only pull requests, equal-tree pull requests,
  all-deferred runs). A workflow that tests the `verdict` output for `== 'pass'`
  to mean "clean", or that lists the five earlier tokens, must add
  `nothing-checked`. The
  action's `verdict` output no longer reports a pass for a run that verified
  nothing. The exit
  status is unchanged (0). The action accepts `nothing-checked` only beside
  exit status 0, and its job summary says that nothing was checked.

### Changed

- The action's gate defaults: intent-guard 1.7.0 to 1.8.0, dep-guard 0.9.0 to
  0.10.0, vault-guard 1.8.0 to 1.9.0, with the matching `TAG_` constants in
  the backward-pin rule.

## [0.7.0] - 2026-09-29

**A minor package release.** `@vaultcompass/conductor` moves to 0.7.0 on npm
and the action's `conductor-version` default moves to `0.7.0` in lockstep,
the same number the `v0.7.0` tag names. This is a minor bump rather than a
patch: a new CLI option (`--text-report`), a new action output (`verdict`),
and the action now running the gates once for the job and the comment all
change what the umbrella does and exposes, not just how it reports it. The
0.6.1 action-only change (the signature-audit retry) is included, and is
described in its own section below.

### Added

- A verdict token: the text report's second line, directly under the version
  line, now reads `verdict-token: <token>`, and `conductor run` prints the
  same token on its job-log line. A closed set that labels the umbrella's own
  exit decision and decides nothing: `pass`, `advisory-blocked (N)`,
  `unenforced-findings (N)`, `blocked (N)` and `could-not-run`, with that
  precedence when several apply. `unenforced-findings` is the state a plain
  exit 0 used to hide: a run whose only blocking findings, or could-not-run,
  sit on `enforce: false` gates exits 0, and calling that `pass` would repeat
  the problem the token exists to fix. The closing `verdict:` sentence and
  the SARIF log are unchanged (issue #85).
- `conductor run --text-report <path>`. With `--format sarif` it writes the
  text report to that file from the same run, exactly what `--format text`
  would have rendered for the result, and runs no gate a second time. With
  `--format text` it is refused as a usage error (exit 2) before any gate
  runs (issue #85).
- The action has a `verdict` output carrying the token of the run that decided
  the job, and the gates step writes `conductor verdict: <token>` to the job
  summary. The token is validated against the closed set and against the
  exit status before it is published: a token that does not match the exit
  status is replaced by `could-not-run` (non-zero exit) or `unknown` (exit
  0), and the text report is deleted so the comment says it produced none.
  When the gate packages could not be verified and no gate ran, both say
  `could-not-run`, and the summary carries the reason. Both are empty or
  absent when the installed `conductor-version` predates `--text-report`.

### Changed

- The action no longer runs the gates a second time to render the pull
  request comment. The gates step now asks its one run for the SARIF log and
  the text report together, and the comment step posts that file, so the
  comment, the verdict token and the job's exit code are one run's answer
  rather than two that could disagree on a time or network dependent gate,
  and a pull request with the comment on costs one gate run instead of two.
  The comment step still runs nothing when the packages could not be
  verified, and now says so plainly when the gates step wrote no report.
  An installed `conductor-version` that does not know `--text-report` is
  detected by asking the binary (`run --help`), and keeps the old second-run
  comment; the gates step exit status is conductor's own in every state.
- The README now documents that the first-pull-request refusal recurs once
  on every new base branch, and that a `branches:` filter on the workflow
  trigger must include release and production branches so the promote pull
  request is still checked (issue #87).

### Fixed

- The install step's raw print of the `npm audit signatures` output, both
  attempts, now strips carriage returns, so text after one in that output can
  no longer start a line the runner's log reader would honour as a workflow
  command. The flattened `::error::` and `::notice::` arguments already did
  (issue #83).

**The consumer cost.** On a pull request, the backward-pin rule now refuses
`conductor-version` below `0.7.0`, because `TAG_CONDUCTOR_MINOR` moved with
the default and that constant is what the rule measures a pin against. A
workflow pinning `conductor-version: 0.6.0`, the version this README's own
examples named before this release, is refused rather than run. The migration
is to remove the input, whose default is the version this tag ships, or to
raise it to `0.7.0` or newer. The other three gate defaults and their
constants do not move in this release.

## [0.6.1] - 2026-09-29

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.6.0 on npm and the action's
`conductor-version` default stays `0.6.0`.

### Fixed

- The action's install step failed an advisory run on a single
  transient registry attestation failure. `npm audit signatures` is now run
  once more after a short pause (`AUDIT_RETRY_DELAY_SECONDS`, 5 seconds) when
  the first attempt exits non-zero. It happened twice in one week with
  nothing wrong: on 2026-09-22, and again on 2026-09-29 in run 36522330217,
  where the same pins had verified cleanly two hours earlier in run
  36514871399. Each cleared on a plain re-run, and the flagged package was
  verified untouched both times. A pass on the retry continues and prints a
  `::notice::` naming what the first attempt said; a second failure fails
  closed exactly as before, with the second attempt's reason prefixed by
  "attempted twice".
  One retry and no more, and `verification-ok` is still written only after an
  audit has passed (issue #81).

## [0.6.0] - 2026-09-27

**A minor package release.** `@vaultcompass/conductor` moves to 0.6.0 on npm
and the action's `conductor-version` default moves to `0.6.0` in lockstep,
the same number the `v0.6.0` tag names. This is a minor bump rather than a
patch: two trust-boundary fixes, a reporting legibility pass, a new
`--project` option and two gate default moves all change what the umbrella
does or installs, not just how it reports it.

- **Fixed:** a pull request whose net diff is empty (a value committed and
  then backed out inside the same pull request) built a merge ref whose tree
  was byte-identical to the base branch's, and the equal-tree refusal in
  `refuseTrustBaseRef` treated that exactly like a trust base that resolves
  to the head or the merge commit itself: exit 2, nothing checked, including
  secrets-history (gitleaks), whose whole job is history rather than the
  tree and which had something to find. Found in the public proof
  repository's `proof/secret-in-history` pull request, at commit 21aebe9,
  before a third commit was added to move the tree and make the ordinary
  shape run instead. The refusal now makes one exception, and only one: a
  merge commit whose first parent is the trust base is not refused, because
  that is precisely the shape GitHub's own merge ref takes on an
  empty-net-diff pull request, and first-parent identity (never ancestry) is
  what tells it apart from the pull request's own branch, which is also an
  ancestor of the merge commit, also carries the same tree, and must keep
  being refused. Nothing about the ordinary refusals relaxes: the same
  commit as HEAD, a non-merge HEAD with an equal-tree ancestor, and the
  trust base resolving to HEAD's second parent are all refused exactly as
  before. In the one accepted shape, every enabled gate whose input is git
  history rather than the tree (gitleaks today) still runs, with its
  ordinary arguments; every other enabled gate is reported as tree-unchanged
  rather than spawned, with its own line in the report, its own clause on
  the one-line summary, and its own `conductor/tree-unchanged` SARIF
  notification, and none of it reaches the exit code (issue #69).

- **Security:** `refuseTrustBaseRef` only refused a `trust-base` ref that
  resolved to HEAD's own commit or to HEAD's own tree, which covers HEAD
  itself and an unmoved `origin/<pr-branch>`; once the base branch had moved,
  `origin/<pr-branch>` matched neither test, so a same-repo pull request could
  set `trust-base` to its own branch, in its own workflow file, and have
  conductor read `.guardrails.yaml` from the pull request after all, handing
  the pull request the whole policy. Found in review of #53. dep-guard's own
  base input took the stronger line for exactly this reason in 0.8.0: on a
  `pull_request` event an explicit value is refused outright. **action.yml's
  validate step now does the same for `trust-base`**, refusing an explicit
  redirect outright on a `pull_request` or `pull_request_target` event and
  naming the value given and the fix. Separately, `refuseTrustBaseForPullRequest`
  in the CLI catches a misconfigured or innocent-looking `--trust-base` when
  `GITHUB_BASE_REF` is set in the environment: the ref is accepted only when it
  resolves to the same commit as `origin/$GITHUB_BASE_REF`, which is what the
  Action itself always passes, so an ordinary pull-request run is unaffected
  (issue #58). **Neither layer closes anything against a pull request that
  edits its own workflow file** -- omitting `--trust-base` entirely, blanking
  `GITHUB_BASE_REF` in a step's own env, or pinning `uses:` to a tag published
  before this fix are all still open there, exactly as the README's "those
  four inputs may not pin backward" boundary already says of the same
  workflow-file risk; the control for a workflow edit is branch protection on
  the base branch with review required for `.github/workflows`, and nothing
  here substitutes for it. **The one consumer cost:** a workflow
  that set `trust-base` explicitly on a pull request must remove the input;
  the Action already derives `origin/$GITHUB_BASE_REF` itself on that event.

- **Fixed:** the vulnerabilities and dependencies summary lines could not
  tell a clean run from one that checked nothing. osv-scanner 2.x prints
  `results[]` only for a lockfile with findings, so a clean scan of one
  lockfile and a run that scanned none both printed `sources 0`; the
  vulnerabilities line now names the lockfiles the umbrella actually passed
  with `--lockfile`, by count and name, and separates that from
  `sources-with-findings`, the count osv-scanner itself reported. The
  dependencies line showed dep-guard's mode and corpus date but nothing
  about whether it ran online, so a quiet run and an offline one read the
  same; the line now prints `online true` or `online false` from dep-guard's
  own run-level `online` object when the installed dep-guard sends one and
  it names the field (read when present, a dep-guard release after 0.8.0),
  including the lookup count and the count skipped by its budget, because
  dep-guard also turns online checks on from its own config with no
  `--online` flag at all, and only dep-guard's own claim can be trusted
  about what it actually did. When there is no such claim to read, the line
  prints `online-flag passed` or `online-flag not passed` instead, naming
  only what the umbrella asked for rather than asserting a fact about what
  ran. An older dep-guard's own `online-deadline-exceeded` diagnostic still
  surfaces unchanged, and the umbrella never mints a second note about the
  same budget-exceeded event. A malformed `online` object is ignored rather
  than failing the gate: this is reporting, not judgment, and none of it
  reaches a severity, `blocking`, or the exit code. Both facts are also
  carried into the normalized gate details, and every gate's whole
  `run.details` bag is now published into SARIF as that gate's run
  properties, not only these two: vault-guard's `ignoredReported`,
  intent-guard's `reasons` and `driftCategories`, and gitleaks' own entries
  all reach a published log the same way, verbatim, even where the text
  report hides or filters them (issue #72).

- **Added:** intent-guard 1.7.0's own advance-notice warnings now appear on
  the intent line. 1.7.0 warns, rather than blocks, when a frozen contract's
  `protected_paths` or `allowed_paths` carries an entry no git path can ever
  match, and says the same shape will become a blocking reason in 2.0.0.
  conductor reads that gate's optional `warnings` array and relays each
  string as a note under the intent gate in the full report (`--verbose`, a
  non-clean run, or the pull-request comment, which always renders with
  `--verbose`), the same text-report channel dep-guard's own run diagnostics
  already print under, and counts it, without its text, in the clean
  one-line summary's note count otherwise. It is also a note-level
  notification in the SARIF log, a relay this release adds for
  intent-guard's own warning code only: dep-guard's run diagnostics still
  have no SARIF path. This is reporting only: no severity, no fingerprint,
  no finding, and no change to the composed exit code. Absent on an
  installed intent-guard older than 1.7.0, and ignored rather than treated
  as a could-not-run when the field is present but malformed.

- **Fixed:** a constraint finding intent-guard 1.6.0 caps at advisory,
  because its source is a prose rules file (CLAUDE.md, AGENTS.md, GEMINI.md,
  cursor rules), was rendered as a blocking, high-severity finding whenever
  the run blocked for any other reason. `normalizeIntentGuard` derived every
  drift finding's `blocking` flag and severity from the run's own
  `drift.action`, on the rule that the gate raises one reason for the whole
  score and none per finding; intent-guard 1.6.0 broke that premise for this
  one case without adding a field to say so; `finding_details[]` still
  reports `strength: "strong"` for a capped prose match exactly like an
  uncapped one, and the constraint's source is never carried onto the
  finding. The only surviving signal is the literal "advisory " prefix
  intent-guard's own drift.ts puts on the finding's message, which the
  normalizer now matches: a `constraint_violation` finding whose message
  starts with that prefix is never blocking and renders at `low` severity,
  regardless of `drift.action`, while every other drift finding in the same
  run, including an uncapped constraint violation, is unaffected. Nothing
  about the composed exit code changes either way; that already came from
  intent-guard's own exit code. **This is an interim fix, not a closed
  loop:** conductor is keyed to intent-guard's message text, and nothing in
  this repository detects an upstream rewording of that prefix -- the
  downgrade would silently stop matching and a capped finding would render
  blocking again with no warning anywhere in the report. Filed upstream as
  intent-guard #114, asking for a machine-readable per-finding field.
  Found by independent review of intent-guard PR #93 (issue #34).

- README: the advisory-workflow recipe now says why it carries no `paths:`
  filter by default. The main reason is not coverage, it is that GitHub
  treats a `paths:`-skipped required workflow as never having run rather
  than as passed, so a required check with no matching run sits pending
  forever and a docs-only pull request cannot merge; GitHub's own docs say
  so. Coverage is the second reason: gitleaks and vault-guard read the whole
  changed set because a secret can land in any file, so a filter that skips
  a docs-only pull request skips secrets scanning on it too. The recipe
  shows GitHub's own `paths:` syntax as an explicit trade for an adopter who
  wants it anyway, plus a note that renaming the JOB (not the workflow)
  means updating branch protection's required-checks list separately, since
  GitHub matches a required check by the job's context name, never the
  workflow's name (issue #39).

- **Added:** a `--project <dir>` option on `conductor init` and `conductor
  run`. dep-guard, vault-guard and intent-guard each take a path or
  `--project`, so a script can point any of them at a repository; conductor
  took nothing, so the only way to run it against a directory was to change
  into it first, which forces a `cd` compound onto every scripted call.
  Found setting up the public proof repository as a first-time adopter
  (issue #55). Omitting the flag is untouched on both commands: `run`
  resolves the root from the current directory exactly as it always has, and
  `init` and `init --revert` pass the current directory straight through to
  their own existing repository-root discovery, which already reports a
  non-repository as a structured conflict rather than throwing. Only an
  EXPLICIT `--project <dir>` goes through new resolution: the value resolves
  against the current directory when it is relative, and the repository root
  is then discovered from the result with the same `git rev-parse
  --show-toplevel` call `repoRoot` already made for the current directory,
  so a subdirectory of a repository resolves to that repository's top level.
  A path that does not exist, is not a directory, or is not inside a git
  repository is a usage error naming the path and exits 2, never a silent
  fall back to the current directory. From there on the resolved root is
  threaded through explicitly exactly as it already was: nothing downstream
  reads the working directory again, so the trust-base checks, the
  node_modules/.bin skip on a pull-request run, the program-vetting rules,
  and every child gate's own working directory are unaffected by where the
  flag points, only by what the resolved root is.
  The Action itself gains no new input: it always runs from the checkout it
  is given, and this flag is for scripted and local use outside it.

- **The umbrella now installs `dep-guard` 0.9.0 and `intent-guard` 1.7.0 by
  default, up from 0.8.0 and 1.6.0.** dep-guard 0.9.0 makes all four online
  checks honour npmrc registry pins and the default registry, adds a
  configurable online lookup budget whose default is larger on a
  pull-request run and which the report's own summary now shows, and
  resolves an alias lookup under the vouched name. intent-guard 1.7.0 warns
  on a `protected_paths` or `allowed_paths` entry that matches no git path,
  rather than doing nothing about it, and turns that same shape into a
  blocking reason starting in 2.0.0; this is the warning the "advance-notice
  warnings" entry above teaches conductor to relay as a report note. Their
  own `TAG_DEP_GUARD_*` and `TAG_INTENT_GUARD_*` constants in `action.yml`
  move in lockstep with the defaults, since those constants are what the
  pull-request backward-pin rule measures a pin against. `vault-guard-version`
  stays at `1.8.0`; it does not move in this release.

  **The consumer cost.** On a pull request, the backward-pin rule now refuses
  `dep-guard-version` below `0.9.0` or `intent-guard-version` below `1.7.0`,
  the same as it already refused older pins of the other two inputs. A
  workflow carrying either of those lines pinned explicitly to the old
  default (`0.8.0` or `1.6.0`) is refused rather than run, because this tag
  ships the newer gates and the rule will not let a pull request judge itself
  with an older one. The migration is to remove the input, whose default is
  the version this tag ships, or to raise it to `0.9.0` / `1.7.0` or newer.
  `TAG_CONDUCTOR_MINOR` moved too, with `conductor-version` itself: a
  workflow pinning `conductor-version: 0.5.0`, the version this README's own
  examples named before this release, is now refused on a pull request for
  the same reason and needs the same fix.

## [0.5.1] - 2026-09-27

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.5.0 on npm and the action's
`conductor-version` default stays `0.5.0`.

### Changed

- **The umbrella now installs `dep-guard` 0.8.0 and `intent-guard` 1.6.0 by
  default, up from 0.7.0 and 1.5.2.** What reaches an adopter through the
  umbrella: dep-guard 0.8.0 adds the publish-age check, which runs only when
  the `dependencies` gate's options set `online: true` and then reports a
  dependency published inside its age floor at high, so it blocks at the
  default threshold; the umbrella already passes dep-guard `--base` on a pull
  request, so dep-guard's own new Action input is not involved here.
  intent-guard 1.6.0 makes two changes that can REDUCE what the intent gate
  blocks: a constraint sourced from a prose rules file (`CLAUDE.md`,
  `AGENTS.md`, `GEMINI.md`, cursor rules) is now advisory and never fails the
  run, and drift matching is coverage-based, with a partial match reported
  but never reaching the exit code. A repository that relied on either to
  block will see fewer blocking intent findings after this move. (1.6.0 also
  gives `intent-guard extract` a `--protected-path` flag; the umbrella never
  calls `extract`, so that one does not reach it.) Their own `TAG_DEP_GUARD_*`
  and `TAG_INTENT_GUARD_*` constants in `action.yml` move in lockstep with
  the defaults, since those constants are what the pull-request backward-pin
  rule measures a pin against. `vault-guard-version` stays at `1.8.0` and
  `conductor-version` stays at `0.5.0`; neither changes in this release.
  Outside a pull request, a workflow that pins either input explicitly is
  unaffected by this default move, and the change only reaches an adopter
  who left the input at its default; on a pull request the next paragraph
  applies.

  **The consumer cost.** On a pull request, the backward-pin rule now refuses
  `dep-guard-version` below `0.8.0` or `intent-guard-version` below `1.6.0`,
  the same as it already refused older pins of the other two inputs. A
  workflow carrying either of those lines pinned explicitly to the old
  default (`0.7.0` or `1.5.2`) is refused rather than run, because this tag
  ships the newer gates and the rule will not let a pull request judge itself
  with an older one. The migration is to remove the input, whose default is
  the version this tag ships, or to raise it to `0.8.0` / `1.6.0` or newer.

## [0.5.0] - 2026-09-26

**A minor package release.** `@vaultcompass/conductor` moves to 0.5.0 on npm
and the action's `conductor-version` default moves to `0.5.0` in lockstep,
the same number the `v0.5.0` tag names. This is a minor bump rather than a
patch: two new gate roles and two behaviour changes to `conductor init` both
change what the umbrella does, not just how it reports it.

- **Behaviour change:** `conductor init` no longer writes a pre-commit hook
  by default. It writes only `.guardrails.yaml` and the manifest, and prints
  one line saying no hook was written and how to add one. Pass `--hook` to
  get the previous behaviour. `--adopt` and `--force` now error when given
  without `--hook` on an init, rather than being silently ignored, since both
  are entirely about the hook. `--revert` is unaffected: it still removes a
  hook a previous `--hook` run wrote. A repository whose hook came from an
  older conductor must re-run `conductor init --hook` to refresh it: a plain
  re-init no longer touches hooks at all, and now prints the no-hook line
  even while that older hook still sits on disk. `.git/hooks` is never part
  of a clone, so writing one unconditionally could never reach a second
  contributor's checkout anyway; the README now documents re-running
  `conductor init --hook` on each clone that wants it (issue #48).
- Fixed the job-log summary line `conductor run --output` prints after
  writing a report to a file: it used to report "N gate(s), N finding(s)"
  even when the trust base was refused and no gate ran at all, because a
  refused run's report carries one could-not-run outcome per enabled gate,
  which read exactly like N real findings on a log with no comment and no
  `--verbose` to explain it. It now prints the same refusal sentence the
  pull-request comment's compact body uses, naming what was refused and why,
  instead of a count. An ordinary run's line is unchanged (issue #46).
- **Behaviour change:** `conductor init` now writes the intent gate enforced
  (`enforce: true`) when a frozen intent contract already exists at init
  time (`.intent-guard/intent-contract.yaml`, or the pre-1.3.0
  `.conductor/intent-contract.yaml`), instead of always leaving it
  unenforced. Without a frozen contract it is still written unenforced,
  now with a comment explaining why and what to change once one is frozen.
  This can turn a green check red once a contract is frozen: before this, a
  frozen contract with protected paths produced findings on a pull request
  without ever failing the check, which needed a separate commit to fix on
  the public demo repository (issue #57).
- On a pull-request run, the gate runner now also passes `--base` to
  dep-guard, pointing at the same ref as `--trust-base`. Before this,
  dep-guard only ever received `--trust-base` from the umbrella, so every
  scan had no earlier revision to compare dependencies against and the
  lockfile-tamper comparison signals never ran, even through a pull request
  (dep-guard issue #62). `--base` is never added on a staged run, since
  dep-guard's own CLI refuses `--staged` and `--base` together; vault-guard
  and intent-guard are unaffected, since the umbrella never passed either
  gate a `--base` flag and still does not.
- Added: two gate roles, `secrets-history` (gitleaks 8.19 or later, git
  history mode) and `vulnerabilities` (osv-scanner 2.x). Both are installed
  by the adopter, never by conductor; a missing binary is could-not-run.
  Findings appear in the report and SARIF like any gate. On a pull request
  their config files (`.gitleaks.toml`, `.gitleaksignore`,
  `osv-scanner.toml`) are read from the base ref, with a neutral stand-in
  when the base has none, and a head-side change is reported as a proposal.
  gitleaks' exit for a leak is moved to 3 so its error exit 1 reads as
  could-not-run, and a clean gitleaks exit that logged a git error is
  could-not-run too. On a pull request gitleaks also ignores inline
  `gitleaks:allow` comments. osv-scanner is handed each tracked npm-family
  lockfile by name (`git ls-files`, never a directory walk, so `.gitignore`
  cannot hide one); with none tracked it is not spawned and the gate is
  clean with a note, as is its own exit 128. On a pull request gitleaks runs
  from a directory holding the base ref's copies of any files its config
  extends, scans merge commits by their first-parent diff (one finding per
  leak, other commits listed), and logs at a pinned info level. `init`
  says in one line when it enabled an external gate because the tool was on
  this machine's PATH. Unchanged by the two new roles: the three npm gates'
  exit reading, version probe and timeout; their argv changes only where the
  base-ref bullet above says so.

## [0.4.7] - 2026-09-26

**A package release.** `@vaultcompass/conductor` moves to 0.4.7 on npm and
the action's `conductor-version` default moves to `0.4.7` in lockstep, the
same number the `v0.4.7` tag names. The Action input this release adds
requires the CLI flag it depends on, so the two ship together.

- Added `conductor run --advisory` and the Action's matching `advisory`
  input. Advisory now means "findings do not block", never "the step cannot
  fail": the flag maps exit 1 to exit 0, and leaves exit 2 (a gate that could
  not run) untouched. Adopters running the umbrella with `continue-on-error`
  on every step had that setting swallow a real crash for two days
  (issue #36), because it could not tell a blocking finding from a gate that
  never ran. The Action passes the flag to both the gates step and, when
  `pr-comment` is on, the step that renders the pull request comment, so the
  comment's own verdict line matches the job's actual exit code. The README's
  advisory recipe now sets `advisory: true` instead of `continue-on-error`,
  with no `continue-on-error` anywhere in it. The flag and the Action input
  ship together, so this lands only in a package release: a tag moved without
  the package would offer an input the umbrella does not understand, and
  `--advisory` would be an unknown flag there, exiting 2.

## [0.4.6] - 2026-09-25

**A package release. The tag and the package converge.**
`@vaultcompass/conductor` moves to 0.4.6 on npm and the action's
`conductor-version` default moves to `0.4.6` in lockstep, the same number
the `v0.4.6` tag names.

- **A gate that could not run now says so, instead of looking like a missing
  tool.** Reported by an adopter whose check went red for two days while
  scanning nothing, with `conductor: command not found` as the only symptom.
  `npm audit signatures` had failed transiently, the step died under `set -eu`
  before the line that puts the install on `PATH`, and the pull-request comment
  step (which runs on failed runs by design) reached for a binary it could not
  resolve, swallowed that, and posted a comment built from an empty file.

  Fail-closed is unchanged: an unverified install still exits non-zero and no
  gate runs. What changed is everything around it. The `PATH` write now
  precedes the audit, so no fail-closed check can disguise itself as a missing
  tool. The audit's failure carries its reason into the step outputs and a
  workflow error. The comment step posts a compact could-not-run note naming
  the reason, and says plainly that a registry or sigstore outage produces this
  too, because the alternative is an adopter reading "signature verification
  failed" on their own pull request and fearing the worst. `pr-comment.mjs`
  never posts an empty report as if it were a result.

  The comment step runs the umbrella only when the install step positively
  recorded that verification passed, rather than when no failure was flagged.
  The packages are on disk well before the audit, so a failure anywhere earlier
  would otherwise leave nothing verified and no flag set.

- Conductor invokes **itself** by absolute path, matching dep-guard,
  vault-guard and intent-guard, which all document this as resistance to a
  workflow that prepends its own `node_modules/.bin`. `PATH` still carries the
  install prefix, because the umbrella resolves each *gate* by name and that is
  the only thing that needs it.

- Documented why the first pull request that adds `.guardrails.yaml` is inert, and that the preview of an unmerged policy is `conductor run --verbose` on your own checkout.

- Pinned the Action's npm floor (10.5.2), version-shape regex, `--ignore-scripts` install, and `npm audit signatures` step in a drift check, so a quieter edit of those lines goes red here. The hygiene blocklist comment now names all four family repositories. Adopter feedback is linked from the README, and the invariant citation for the umbrella's own finding ids now points at README.md:980-984.

- **The text report now carries conductor's own version, as its first
  line** (`conductor <version>`), sourced from the same `package.json`
  version the SARIF renderer already carries. This report is also the
  pull-request comment body, and until now nothing on it said which
  conductor produced it. Left off the one-line clean summary on purpose;
  that line stays exactly one line.
- **The `pr-comment` step's text run now takes `--compact-on-refusal`.**
  When the trust base was refused and no gate ran, the comment shrinks to
  the version, the verdict, and every refusal detail line the full report
  would have printed for this case (the reason and, when the base ref
  carries no policy file at all, the remedy that reason names), instead of
  the full per-gate report. There is no pointer at a step log: a fork's
  read-only token cannot even show the commenter that log, so the reason
  has to be readable on the comment itself. An adopter with no policy on
  the base ref yet otherwise got a full sticky comment on every push whose
  entire content was "refused, nothing checked". The new `--compact-on-refusal`
  CLI flag is a no-op on any run that was not refused; exit codes, verdict
  semantics, and when the comment posts are unchanged.
- **README: the advisory-check section now includes a complete copy-paste
  job** (checkout, setup-node, an explicit fetch of the base ref, and the
  conductor step with `pr-comment: true`), with `continue-on-error: true` on
  every fallible step so a required job never goes red over a hung or failed
  advisory step, and a note that 0.4.5 already self-fetches the base so the
  explicit fetch step is belt and braces rather than a requirement.
- README: documented running the gates as an advisory check with a step
  `timeout-minutes`, since `continue-on-error` swallows a failing exit code
  but does not bound a step that hangs. Notes that the Action already caps
  each gate's own subprocess at 120 seconds and reports a timeout as
  could-not-run, so the step timeout is an outer bound rather than the
  primary control. Surfaced by an adopter during advisory dogfooding.
- **Split `init.ts` into `init-hook-detect.ts`, `init-manifest.ts`, and
  `init-policy.ts`**, a pure refactor with no behaviour change of its own.
  Alongside it, `conductor init` now prints a note on when a written policy
  takes effect: the pre-commit hook uses the working-tree file on the very
  next commit, since it runs `conductor run --staged --stage commit` with
  no trust-base flag, while a pull request is judged by the base branch's
  copy and reports could-not-run until the file is merged there. The note
  appears on write, dry-run and already-installed runs and never on a
  conflict, and tests pin all of those renders.

## [0.4.5] - 2026-09-20

**A package release. The tag and the package converge.**
`@vaultcompass/conductor` moves to 0.4.5 on npm and the action's
`conductor-version` default moves to `0.4.5` in lockstep, the same number
the `v0.4.5` tag names. Versions 0.4.1 through 0.4.4 were action-only
releases that moved the tag while the package stayed at 0.4.0; this release
re-converges the two numbers.

- Fixed the validate step's version-shape check to refuse a leading zero
  (`01.2.3`, `0.6.00`), matching the sibling scanners' regex; npm reads a
  value it cannot parse as a version as a dist-tag instead, which is the
  exact hole this check exists to close.
- Added a test covering the same-minor, lower-patch backward-pin refusal
  (the W3 patch-comparison arm), the only one of the four version inputs
  reachable through it being intent-guard.
- README: added a canonical `uses: vaultcompasshq/conductor@v0.4.4` example
  and updated the other consumer-facing examples to match; `uses: ./` reads
  `action.yml` from the caller's own tree and is not a form a real consumer
  should copy.
- **A pull-request run against a base ref with no `.guardrails.yaml` now
  reports could-not-run through the same path as any other unusable trust
  base**, with the reason in the text report (stdout) rather than only on
  stderr, a `verdict: exit 2` line, and the head's own gates named as
  `DID NOT RUN (preparation-failed)`. This case already exited 2 before this
  change, but through an uncaught `PolicyError` that printed one line to
  stderr and left stdout (and the SARIF file) empty, so a run in advisory
  mode read as a red step with nothing useful attached, and the `pr-comment`
  step had no report text to post. Two consumer teams hit exactly this on
  their first pull request, before `conductor init` had landed on their base
  branch (see FINDINGS.md, 2026-09-20). This is a judgment call about which
  side of the line a case sits on: a base ref that DOES carry a policy file
  in which every gate is disabled or deferred is a decision someone wrote
  down on purpose and still reports a clean exit 0; only an ABSENT config on
  the base is treated as could-not-run.
- **`action.yml` now shallow-fetches the trust base for a pull-request run**
  when the checkout does not already carry it (the `actions/checkout`
  default is `fetch-depth: 1`, the head commit alone), so a consumer no
  longer has to add their own fetch step to make `origin/<base>` resolve.
  The fetch is a no-op when the ref already resolves, never fails the job
  when it cannot reach the remote (a `::warning::` names the exact command
  to add instead), and uses an explicit `<ref>:refs/remotes/origin/<ref>`
  refspec rather than a bare `git fetch origin <ref>`, which only updates
  `FETCH_HEAD` and would have left the ref just as unresolvable on a
  single-branch checkout.

## [0.4.4] - 2026-09-19

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.4.0 on npm and the action's
`conductor-version` default stays `0.4.0`.

### Added

- **A `pr-comment` opt-in input on the Action**, for an advisory
  (non-required) run whose findings would otherwise live only in the job's
  exit code and log. Set to exactly `"true"` (default `"false"`, so an
  existing consumer is unaffected), it posts conductor's own text report as a
  pull request comment, only on a `pull_request` or `pull_request_target`
  event and only with `permissions: pull-requests: write` granted on the
  calling job. The comment is **sticky**: a hidden marker in the body lets a
  re-run find and update that same comment rather than adding a new one every
  push. **Fork-safe by construction**: the default `GITHUB_TOKEN` on a fork
  pull request is read-only regardless of the granted permission, so the post
  fails there; the step catches that, prints a `::warning::`, and continues
  rather than failing the job or changing the gate's own verdict. The report
  reaches `gh` by file, never interpolated into a command line, using `gh
  api`'s `-F` (file-read) form rather than `-f` (literal-string), which
  matters because they take the same `key=@path` shape and only one of them
  reads the file. The sticky match requires the marker AND that the existing
  comment was authored by the GitHub Actions bot, not the marker alone: on
  `pull_request_target`, which hands this step a write token even though the
  pull request is untrusted, anyone who can comment on the pull request
  could otherwise plant the marker in their own comment ahead of conductor's
  first run and have every later run silently PATCH it. An optional
  `pr-comment-marker` input overrides the built-in marker, for a workflow
  that runs this Action more than once against the same pull request (one
  package in a monorepo per run); left unset, behaviour for a single
  invocation is unchanged. See the README's "The report as a pull request
  comment" section, including the note there on the real-`gh` smoke test
  (`scripts/tests/pr-comment-smoke.test.mjs`) this surface needs before a
  release, since the offline suite's `gh` shim cannot distinguish `-f` from
  `-F`.

### Changed

- **The umbrella now installs `vault-guard` 1.8.0 and `dep-guard` 0.7.0 by
  default, up from 1.7.0 and 0.6.0.** Both releases fail closed on an empty
  scan rather than reporting one that never ran as a clean pass. Their own
  `TAG_VAULT_GUARD_*` and `TAG_DEP_GUARD_*` constants in `action.yml` move
  in lockstep with the defaults, since those constants are what the
  pull-request backward-pin rule measures a pin against. `intent-guard-version`
  stays at `1.5.2` and `conductor-version` stays at `0.4.0`; neither changes
  in this release.

  **The consumer cost.** On a pull request, the backward-pin rule (added in
  0.4.3) now refuses `vault-guard-version` below `1.8.0` or `dep-guard-version`
  below `0.7.0`, the same as it already refused older pins of the other two
  inputs. A workflow carrying either of those lines below the new floor is
  refused rather than run, because this tag ships the newer scanners and the
  rule will not let a pull request judge itself with an older one. The
  migration is to remove the input, whose default is the version this tag
  ships, or to raise it to `1.8.0` / `0.7.0` or newer.

## [0.4.3] - 2026-09-18

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.4.0 on npm and the action's
`conductor-version` default stays `0.4.0`. What moves is the intent gate the
action installs.

### Security

- **On a pull request, the four `*-version` inputs may not pin BACKWARD.** The
  validate step checked that each input is an exact version and nothing more,
  which is not the control for version choice: on a same-repo `pull_request`
  event GitHub runs the workflow file from the head, so those four pins are
  written by the pull request being judged. Once a gate has two published
  versions, a pull request could pin back to the release that predates the rule
  which would have caught it, clear the shape check, and be judged by the rule
  set it chose for itself. That is the same class of hole as an input that
  turns pull-request mode off, which this action refuses to offer, except that
  deleting a control reads as deleting a control while `intent-guard-version:
  1.4.0` reads as ordinary version management.

  Where `GITHUB_BASE_REF` is set, the step now refuses any of the four inputs
  naming a version below the one this action tag ships, naming both numbers and
  the fix, which is to remove the input. Pinning **forward** is still accepted
  there, on an assumption the rule does not enforce: that a newer gate is at
  least as strict. Forward pins are not bounded.

  Each input has its own constant in `action.yml`, separate from
  `TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts` even where the numbers
  agree. That floor is flag compatibility, the oldest build that understands
  `--trust-base`; these are the tested versions this tag ships, and one
  constant serving both is how raising one silently raises the other.

  **Where it fires** is exactly where `GITHUB_BASE_REF` is set, which is
  `pull_request` and `pull_request_target`. Push runs are out of scope and the
  shape check stays their only version gate. That is a statement of scope, not
  a safety argument: a push to an unprotected branch runs that branch's own
  workflow file, written by the same author, and is as author-controlled as a
  pull request. It is not covered.

  **What this does not cover:** forks, where the base repository's workflow
  file runs, so a fork author never writes the pins that judge them (the rule
  still fires on a fork pull request and judges the base workflow's own pins,
  so a deliberate backward pin there refuses every fork run); `merge_group`
  events, where `GITHUB_BASE_REF` is empty although the queue branch carries the
  pull request's commits and workflow file, so a consumer whose only required
  check runs there gets nothing from this rule and should keep the
  `pull_request` run required too; and a pull request that deletes the step or
  moves the `uses:` pin, for which branch protection with review required for
  `.github/workflows` remains the control.

  **The cost today** is not one refusal and not one input. Every one of the four
  has published versions below its constant, and counted from the registry on
  2026-09-18 there are 46 pins that a pull request may no longer carry:
  `conductor-version` has 6 below 0.4.0 (0.2.0 through 0.3.0),
  `dep-guard-version` 8 below 0.6.0, `vault-guard-version` 25 below 1.7.0, and
  `intent-guard-version` 7 below 1.5.2. A workflow carrying any of them now
  fails on a pull request. **The migration is to remove the input**, whose
  default is the version this tag ships, or to raise it to that version or
  newer.

  What each input loses differs, and it is worth being exact about it.
  `dep-guard-version` and `vault-guard-version` below the constant were already
  degraded rather than working: their `TRUST_BASE_MIN_VERSION` floors in
  `src/gate-runner.ts` are the same numbers, 0.6.0 and 1.7.0, so on a
  pull-request run the umbrella **withheld** `--trust-base` from those builds.
  Withheld is not a failure: the gate still ran, read its own control inputs
  from the tree under judgment, and was reported on the run's report line, in
  the summary and as a `conductor/trust-base-not-passed` SARIF notification.
  Those pins now become a hard refusal instead. `intent-guard-version` 1.4.0,
  1.5.0 and 1.5.1 were fully functional in pull-request mode, since that gate's
  floor is 1.4.0 and sits below the constant, and they are now refused outright;
  1.2.x and 1.3.x were withheld before. The sharpest cost is
  `conductor-version`: the umbrella holds no floor on itself, so its 6 older
  pins went from fully working to refused with no prior mechanism at all.

### Changed

- **The `intent-guard-version` default moves from `1.4.0` to `1.5.2`.**
  intent-guard 1.5.1 refused `--paths ''`, which is exactly what the umbrella
  sends on a pull request whose change set is empty, so that version turns an
  empty diff into a failed gate. 1.5.2 fixes it. **Never pin 1.5.1 here.** The
  pull-request rule above measures `intent-guard-version` against 1.5.2 from
  this tag on.

  Unchanged, and deliberately: `TRUST_BASE_MIN_VERSION` in
  `src/gate-runner.ts` and the "intent-guard from 1.4.0" line in the README
  both stay at 1.4.0. Those are the floor at which intent-guard understands
  `--trust-base`, which is a statement about a flag rather than about what this
  tag ships, and 1.4.0 still understands it.

## [0.4.2] - 2026-09-18

**An action-only release. The tag moves; the npm package does not.**
`@vaultcompass/conductor` stays at 0.4.0 on npm and the action's
`conductor-version` default stays `0.4.0`.

### Fixed

- The release workflow's "Decide the release kind" step ran before
  `Install dependencies`, but the classifier it runs imports the `yaml`
  package. The v0.4.1 tag failed at that step with `Cannot find package
  'yaml'` before it could decide anything: nothing was published and no
  GitHub Release was created, which is the fail-closed outcome the workflow
  is built for, but it also means v0.4.1 has no Release page. Install now
  runs first. This tag carries everything v0.4.1 described below.

## [0.4.1] - 2026-09-18

**An action-only release. The tag moves; the npm package does not.** Nothing in
the umbrella changed, so `@vaultcompass/conductor` stays at 0.4.0 on npm and
the action's `conductor-version` default stays `0.4.0`.
`vaultcompasshq/conductor@v0.4.1` installs `@vaultcompass/conductor@0.4.0`.

### Security

- **The action no longer runs install scripts, and verifies what it
  installed.** The install step ran `npm install -g` with no
  `--ignore-scripts` on a runner holding the job's token, so every package in
  the resolved tree had arbitrary code execution there on every run. The four
  things this action installs are control inputs: they decide whether a pull
  request may merge.

  It now also runs `npm audit signatures` over the installed tree. That needs
  a root manifest to cover anything: the audit walks the tree's edges out, and
  a global install leaves `<prefix>/lib` with no manifest, so without one the
  audit covers the gates' dependencies and silently skips all four gates.
  Measured on this exact tree: 32 signatures and 8 attestations without the
  manifest, 36 and 12 with it.

  **What the verification proves, stated narrowly** because the obvious
  summary is wrong: it asks the registry for each name and version in the
  tree, the four gates included, and checks the signature served back. It does
  **not** read the installed files, so a tampered install is invisible to it;
  it does **not** defeat a compromised registry, which signs what it serves;
  and a **missing** attestation is not a failure, so it does not require
  provenance even though all four packages publish it.

### Fixed

- **A floor on the npm client, so the action cannot report a clean install as
  tampered with.** `npm audit signatures` is not version-stable: below npm
  **10.5.2** it fails on an untampered install of these very packages, because
  the client's own bundled keys and TUF root are stale. On 10.5.0 it reports
  *"Someone might have tampered with these packages since they were published
  on the registry!"*, naming ours; on 10.2.4 it is `EEXPIREDSIGNATUREKEY`.
  Bisected against a real four-gate install, with a cold cache and a fresh
  home so no newer client could have primed the TUF root or the key set:
  8.19.4, 9.9.4, 10.2.4, 10.5.0 and 10.5.1 fail; 10.5.2 and later pass, with
  10.5.2 verifying the same package and attestation counts as current npm
  rather than a reduced set.

  This action does not install Node itself, by design: the documented workflow
  has the caller do that. So the floor is enforced rather than assumed, and
  the refusal names the npm it found.

  Note that a bare major is not enough: **Node 22.0.0 ships npm 10.5.1**,
  inside the failing band. Pin 20.13.0 or later, or 22.1.0 or later.

### Added

- **`scripts/lib/release-kind.mjs` and `scripts/classify-release-tag.mjs`**,
  ported from the guard repositories. The release workflow knew exactly one
  tag shape, "v" plus the package version, which is right for a package
  release and wrong for an action-only one. An action-only tag now has to
  clear every condition before anything is published: exact semver, ahead of
  the package version, an entry in this file, the package already on the
  registry, and an action default that still matches. A tag failing any of
  them is refused rather than treated as the quieter kind of release.

- **This file.**
