# Commands

Moved here from the README. Back to the [README](../README.md).

`conductor init` writes the policy file and `.guardrails/manifest.json`, the
record `--revert` reads back later. The manifest currently records absolute
machine paths rather than repo-relative ones (see
[Adopting conductor](../README.md#adopting-conductor-the-careful-path)); do not
commit it. When git does not already ignore it, init appends
`.guardrails/` to `.gitignore` (or creates one) and says so; a `.gitignore`
that is a symbolic link or not a regular file is left alone and the line is
printed for you to add. On a policy file that already exists, init lists the
gate roles it has no entry for, with the two lines that add each. An external
gate (gitleaks, osv-scanner) is written enabled only when its binary is found
on the machine running init, with a comment under it that CI must install it;
a CI job without it gets `conductor/gate-missing` and exit 2.

- `--hook` also writes one pre-commit hook running every enabled gate whose
  stage is `commit`. Without it, init writes only the policy file and the
  manifest: no hook, and none of the hook-manager detection below runs
  either. `.git/hooks` is never part of a clone, so a hook one checkout has
  does not follow a teammate's clone, or a fresh clone of your own; each
  needs its own `conductor init --hook`. `--revert` still removes a hook a
  previous `--hook` run left behind, whether or not this invocation passes
  `--hook` itself. A hook under `.git/hooks` records the node and the
  conductor that ran `conductor init --hook` and runs those when the
  checkout has no `node_modules/.bin/conductor` of its own, so starting
  conductor does not depend on the PATH of the shell making the commit (see
  [The hook](design-notes.md#the-hook)). The gates are still found in
  `node_modules/.bin`, on that PATH, beside the recorded node, or, last, in
  the directory of the conductor command that ran init (a global bin
  directory such as a custom npm prefix's), and one found in none of them is
  `binary-missing`, which blocks the commit when that gate is enforced; re-run `conductor init --hook` after moving either. Run it from the main checkout: from a linked
  worktree with no `core.hooksPath` the hook is refused
  (`linked-worktree`), since every worktree runs the main checkout's hook.
  A `core.hooksPath` inside that worktree is written to as usual, since git
  resolves a relative one against each worktree's own root. A `core.hooksPath` pointing at a directory
  that does not exist is named in what init prints, since git runs no hook
  from it.
- `--dry-run` prints every file it would write or change and writes nothing.
  With `--hook` it also prints a hook it would refuse, so
  `conductor init --hook --dry-run` is the preview of `conductor init --hook`.
- `--revert` removes exactly what a previous init wrote, and nothing else.
  A file changed since init is reported and left alone. The one exception is
  the `.guardrails/` line init appends to `.gitignore`: `--revert` does not
  remove it. Nor does it remove a hooks directory init created to hold the
  hook (a `core.hooksPath` directory that did not exist yet): once the hook
  is removed that directory is left behind, empty, unless it is
  `.guardrails` itself, which revert removes once nothing else is in it,
  as it does whenever the manifest goes. The manifest is the record of what to remove, so `--revert`
  refuses, changing nothing and exiting 2 (a `--dry-run` reports the same
  refusal), when the manifest is not exactly `.guardrails/manifest.json`
  under the repository root (a case variant or a link,
  `manifest-not-at-its-path`); when git tracks it under any case
  (`manifest-tracked`: a committed manifest says whatever a commit put in
  it); when it names a path inside the git directory, the common git
  directory, the hooks directory or a `.git` file, judged both by where the
  entry sits and by where it resolves, so a link there pointing into the
  working tree is refused too (`manifest-path-in-git-directory`);
  when a hook entry or the adopted hook is at a path that is not one of the
  two init computes for its own hook, the one `--hook` writes now and
  `pre-commit` in the hooks directory git runs
  (`manifest-hook-path-not-hook`, `manifest-adopted-path-not-hook`). One
  exception (issue 236): after `core.hooksPath` was set since init (husky 9
  setting `.husky/_`, say), the hook init wrote in git's default hooks
  directory, `.git/hooks/pre-commit`, is still removed, but never restored
  to, and only when no hook was adopted, this is not a linked worktree,
  `extensions.worktreeConfig` is not set, the `core.hooksPath` git uses
  comes from the repository's own config file or the global config file
  itself (not an include, a worktree file, the system file, the command
  line or the environment), and git does not track what that path resolves
  to. For a hook entry left behind in a working-tree directory by a
  changed `core.hooksPath`, the refusal prints, for a POSIX sh and git 2.31 or later, a command that
  runs the revert once with `core.hooksPath` set to the former directory
  through the environment and changes no git config, for example
  `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0='hooks-a' conductor init --revert`;
  run it with `--dry-run` first. The command is printed only when the
  recorded file could be a hook init wrote (a regular, untracked file named
  `pre-commit`, not a link and not inside another repository or git
  directory), it sits in a working-tree directory outside every git
  directory, and that directory's name is only letters, digits, `_`, `.`,
  `/` and `-`, not starting with `-`; otherwise the same route is
  described in words. No command and no such route is given for the
  default hooks directory, which every checkout without a `core.hooksPath`
  of its own runs, nor for any directory in a linked worktree, with
  `extensions.worktreeConfig` set, or with `core.hooksPath` from anywhere
  but the repository config or a global config file itself (an include, a
  worktree file, the system file, the command line or the environment): in
  those cases the directory can be another checkout's live hooks. The
  refusal says why, and to check which checkouts run that directory's
  hooks (`git worktree list`, then `git config --show-scope --show-origin
  --get-all core.hooksPath` in each) before deleting anything by hand. With
  no adopted hook recorded you can instead check that the recorded file is
  the hook init wrote and delete it and the manifest by hand, then remove
  `.guardrails.yaml` too, which that leaves behind, but that is offered
  only when the recorded file could be a hook init wrote; for any other
  file the guidance says to leave it alone and repair or delete the
  manifest. With an adopted hook recorded, no command is printed: read
  `adopted.content` first, since the revert writes it into the hooks
  directory as an executable hook, and the manifest holds the only copy of
  the adopted hook, so copy it out before you repair or delete the
  manifest. The manifest is not tracked, so anyone who can write in the
  checkout can forge one: running the printed command on a forged manifest
  removes the marked `pre-commit` it names, and a forged one can get
  conductor's own inactive hook in the default hooks directory removed; see
  docs/INVARIANTS.md, the NOT CLOSED residual on an untracked forged
  manifest, which this does not close); when the manifest has no `adopted`
  field, or one that is neither null nor an object (`manifest-unreadable`);
  and
  when any other entry names one of those two hook paths
  (`manifest-entry-at-hook-path`). A hook at the recorded path that lacks
  the marker init writes into every hook (another tool's, written since) is
  left alone and reported, with or without `--force`, and the rest of the
  revert goes on. An adopted hook is restored only to the computed path and
  only when nothing is there, with the permission bits init recorded for it
  (made executable, never world-writable; 0755 from a manifest written
  before init recorded them): otherwise it is reported
  (`adopted-restore-blocked`), the rest of the revert still happens, and
  the manifest is kept with the adopted content and the recorded hook entry,
  so moving the blocking entry (including a directory) aside and running
  `--revert` again restores the adopted hook. A re-run before that reports the same conflict and
  changes nothing. `--revert` finds the repository from the directory it
  runs in and ignores `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` and
  `GIT_INDEX_FILE`; `GIT_CONFIG_COUNT` and its keys still apply.
- `--adopt` replaces one gate's own pre-commit hook with the umbrella hook.
  Without it, init reports the collision and stops rather than stacking a
  second invocation of a gate that is already hooked. A hook the umbrella
  does not recognise is never replaced, with or without `--adopt`. Only
  meaningful together with `--hook`; without it, init errors rather than
  silently ignoring the flag, because there is no hook for it to act on.
- `--force` acts on a file **conductor itself wrote** and that has changed
  since: on its own it replaces a managed hook somebody has edited, and with
  `--revert` it removes one, restoring an adopted hook if there was one. It
  never overrides a foreign-hook or gate-hook refusal, with or without
  `--adopt`: those hooks were never conductor's, and no flag here turns
  somebody else's file into one this tool may overwrite. Like `--adopt`,
  only meaningful together with `--hook` on an init (not on a `--revert`);
  without it, init errors.
- `--project <dir>` writes into that repository instead of the current
  directory, resolved to its git top level the same way the current
  directory already is, so a script can point init at a repository without a
  `cd` compound.
- `--json` prints the result as one line of JSON on stdout instead of the
  human text, for a script. It applies to `--revert` as well. The exit code is
  the same as without it: 0 when the result is ok, 2 when it is not, and on a
  failed run the JSON is still written to stdout rather than the text to
  stderr. With `--hook`, when a hook is written or planned, the result
  carries `hookRuntime`: `recorded: true` with the `node`, `entry`, `bin`,
  `commandDir` and `privateGid` the hook records (`privateGid` is the Linux
  private group init proved, or null; `bin` is null unless conductor is
  installed in a `node_modules`; `commandDir` is the directory of the
  conductor command that ran init, null unless that command is a link to the
  recorded entry from another directory outside every git working tree
  that nobody but root or, on macOS, an admin, or on Linux you through your
  private group, can write or swap; see
  [The hook](design-notes.md#the-hook)), or `recorded: false` with
  a `reason`. The node, the entry and `bin` are recorded only when no
  account but you or root can change them (issue 255): the path and every
  directory above it are owned by you or root; the path itself, and the
  node's own directory, which the hook puts on PATH, are not writable by
  everyone, sticky bit or not (the sticky bit does not stop another
  account adding a file there, and a gate is found by name); a directory
  above those is writable by everyone only with the sticky bit; and group
  write is accepted only on macOS for group wheel or admin and on Linux for
  your private group, the rule `commandDir` already had. That is what the
  hook checks again at every commit, plus group write, so a path init
  records is one the hook uses at the next commit, all else equal. A node or an entry that fails it is
  `recorded: false`, and `reason` names that path, the nearest entry that
  failed (the path itself or a directory above it), why, and what to do:
  `chmod go-w` on that entry and a re-run when you own it (a second run
  may name another directory, and a directory shared on purpose should not
  be changed), otherwise a node or conductor installed where only you or
  root can write. A path whose owner and mode cannot be read is not
  recorded either, and `reason` says so. The hook
  then finds conductor through `node_modules/.bin` and `PATH`, which is
  what the hook does at commit with a node or entry it refuses; init still
  exits 0. On a GitHub hosted runner, whose tool cache keeps node under
  directories mode 0777 without the sticky bit, that is the result for
  the runner's own node. A `bin` that fails it is left out (`bin: null`)
  and `recorded: true` carries `binRefused`: `dir`, the install's
  `node_modules/.bin`; `writable`, the nearest entry that failed; `cause`,
  `owner` (another user owns it), `world` or `group`; and `owner`, `you`,
  `root` or `other`, who owns `writable`. When the owner and mode of the
  install or a directory above it cannot be read, `bin` is null and
  `binUnreadable` names the install instead; both are printed. The rule is not applied on
  Windows, where the hook skips its own check. `recorded: true` also carries `commandDirRefused` exactly
  when the directory of the conductor command passed every other condition
  for `commandDir`, being outside every git working tree included, the
  platform has uids (so never on Windows), every directory from it up to
  the root is owned by you or root, and the owner
  and mode rule refused it for write by a group or by others: `dir`, the
  directory that was not recorded; `writable`, the nearest refused entry
  (`dir` itself or an ancestor), or the nearest refused entry root owns if
  there is one; and `owner`, `you` or `root`, who owns `writable`. Only one
  entry is named, so after it is fixed a second run may name another. It is
  absent otherwise. A refused hook
  carries no `hookRuntime`.

Examples, the same ones `conductor init --help` prints:

```
# Print every file init would write or change, and write nothing.
conductor init --dry-run

# Write the policy file, the manifest and one pre-commit hook running the
# commit-stage gates.
conductor init --hook

# Write the policy file and the manifest, and print the result as one line
# of JSON for a script.
conductor init --json

# Remove exactly what a previous init wrote.
conductor init --revert
```

The rest of this section, on hook managers already wired into the
repository, applies only when `--hook` is given: none of it is consulted,
and none of it can block the policy file from being written, on a plain
`conductor init`.

A refused hook refuses only the hook. When `--hook` is given and init will
not write the hook (a `core.hooksPath` that points outside the repository, a
hook it does not recognise, another gate's own hook without `--adopt`, a hook
manager's generated hook, a managed hook somebody has edited, or a linked
worktree), it still writes the policy file (when there is none yet) and the
manifest, exactly as a run without `--hook` would, prints what it wrote and
then what it refused and why, and exits 2:
the hook the command was asked for is not there. Once the refusal is dealt
with, `conductor init --hook` again adds only the hook. The refusals that
are not about the hook write nothing: a directory that is not a git
repository, `--adopt` or `--force` without `--hook`, and a manifest path that
resolves outside the repository.

Init recognises the hook manager already wired into the repository. husky is
redirected to the tracked hook it maintains rather than the generated
dispatcher git runs. On a fresh clone, where husky's install has not set
`core.hooksPath` yet, husky is recognised from `package.json` (a `husky`
dependency or devDependency, or a `prepare` script that runs husky) or a
tracked `.husky/` directory, and init writes `.husky/pre-commit` and says the
install still has to run, rather than writing `.git/hooks/pre-commit`, which
husky's install would bypass. This applies only when `core.hooksPath` is not
set at all: one set by hand, even to `.git/hooks`, is left alone. A prepare
script counts only when it runs husky as a command. lefthook and the pre-commit framework are refused, with
the stanza to add to their own config file. simple-git-hooks and yorkie are
refused too, and recognised from the declaration as well as from the hook
file, because the declaration is there on a fresh clone where the generated
hook is not yet: the `simple-git-hooks` or `gitHooks` key in package.json, or
any of the standalone config files simple-git-hooks reads. Their hook text
lives in package.json, which conductor does not write, so the guidance names
the entry to add and `--force` does not override the refusal.

That refusal applies only where git actually runs `.git/hooks`. Both managers
write that directory and neither reads `core.hooksPath`, so a repository that
has pointed git somewhere else has taken their file out of play, and init
proceeds normally without mentioning them.

When a hook an earlier init wrote is still there but git runs its pre-commit
hook from another directory, usually because `core.hooksPath` was set since,
or git skips the hook because it is not executable, init (with or without
`--hook`) and `conductor run` say so in one line that starts `the pre-commit
hook conductor init wrote, <path>, is installed but inactive` and ends with
what to do. Neither changes git config or moves the hook. `conductor run`
prints it on stderr, after the per-gate lines, and not at `--stage ci` or
with `--trust-base`; the report and the exit code are the same with it as
without it. `conductor init --json` carries it in `notes`.

`conductor run` runs every enabled gate and prints one report.

- `--staged` gates the git index against HEAD, which is what the hook does.
- `--format text|sarif`.
- `--stage commit|push|ci` runs the gates at that stopping point and every
  earlier one. With no `--stage` at all, every enabled gate runs, whatever
  its stage. An unknown value is a usage error and exits 2 rather than
  quietly running everything or nothing: a typo in a CI file that runs every
  gate and one that runs none both look like a passing build.
- `--base <ref>` measures the intent gate against what this branch changed
  since `<ref>`, rather than against the index. See
  [Intent at a pull request](intent-at-a-pull-request.md).
- `--trust-base <ref>` reads the **rules** from `<ref>` instead of from the
  tree being judged: this repository's own `.guardrails.yaml`, and every
  control input of the gates that support it. See
  [The pull-request trust boundary](pull-request-trust-boundary.md).
  `--base` and `--trust-base` are independent and a
  pull-request run passes both: `--base` decides which paths are judged,
  `--trust-base` decides what they are judged by. When `GITHUB_BASE_REF` is
  set, an explicit `--trust-base` is accepted only when it resolves to the
  same commit as `refs/remotes/origin/$GITHUB_BASE_REF`, or is the Action's
  private `refs/conductor/trust-base` (issue #58); anyone invoking the
  CLI directly on a pull request, rather than through the Action, gets this
  as its own refusal, named in that section.
- `--adoption-proposal`, with `--trust-base` only and never with `--staged`
  (either is a usage error, exit 2). It decides one thing: what a run does
  when the trust base has no `.guardrails.yaml` and the pull request adds
  one. Without it that run is refused, exit 2. With it the run is a
  **proposal**: the policy the pull request adds is run and reported, and
  the exit code is 0 whatever the gates find, because a base with no policy
  enforces nothing. See [A proposal](#a-proposal) below. On a base that has
  a policy the flag changes nothing. The Action passes it on a pull request
  into the repository's default branch and on no other run; pass it yourself
  only on the same condition, since on any other base branch a missing
  policy may be a gap rather than a first adoption.
- `--spec <path>` names the spec the intent gate imports its contract from.
- `--output <path>` writes the report to a file instead of to stdout, for a
  CI step that uploads it. One line still goes to stdout, because a job whose
  only product is an uploaded artifact otherwise reads as a job that did
  nothing. A path that cannot be written is exit 2, not a green run beside a
  report nobody can read. A relative value resolves against the current
  directory the command was invoked from, not against `--project` or the
  repository root: with `--project` pointing elsewhere, a relative
  `--output` still lands next to where you are, not next to the repository
  being judged.
- `--text-report <path>`, with `--format sarif`, also writes the text report
  to that file **from the same run**: exactly what `--format text` would have
  rendered for this result (`--verbose`, `--compact-on-refusal` and
  `--advisory` respected), and no gate is run a second time. This is how the
  Action gets a SARIF log, a comment body and a verdict token that are one
  run's answer. With `--format text` it is refused as a usage error (exit 2),
  before any gate runs: the text report is the output already, so a second
  copy in a file would only duplicate it. A path that cannot be written is
  exit 2, like `--output`. See "The verdict token" below.
- `--verbose` prints the full per-gate report even when the run is clean.
  Text output only; the SARIF log never changes shape with it. Without it a
  gate prints its first 20 findings, blocking first, and one line saying how
  many more there are; every count, the verdict and SARIF include all of
  them. `--verbose` also lists the lockfiles behind an osv-scanner line
  that groups one advisory across several ("lodash@4.17.20 2 lockfiles
  fix 4.17.21"). A gitleaks finding shows its short commit and the
  fingerprint `.gitleaksignore` takes. With or without `--verbose`, one
  field in a gate's section (a message, a path, a package name, a rule id, a
  line of its stderr) that is over 4,000 characters is cut there and ends
  with `[truncated by conductor, N characters in total; ...]`. The notice
  sends you to the SARIF report when that has the whole text, and otherwise
  says to run the gate on its own: for a stderr line, a partial result, the
  preview, the threshold, or most of a gate's own notes, for example. A
  gate's text cannot be that notice byte for byte in a field that is cut
  this way; the `gate said:` line, the lists of files on the facts line, the
  finding lines at the top of the report and the proposed lines of
  pull-request mode are not, so there it can. With `--verbose` a section
  lists at most 200,000 findings and 200,000 lines of stderr, and says how
  many more there are. A list on one line can still be long.
- `--compact-on-refusal` shrinks the report to the version, the verdict and
  the refusal reason when the trust base was refused and no gate ran,
  instead of the full per-gate report. Built for the pull-request-comment
  step. It has no effect on a run that was not refused, whatever `--verbose`
  says. Text output only; it has no effect on the SARIF log and never
  changes the exit code.
- `--gate <role>`, repeatable. A gate the policy file enables and this flag
  leaves out is named as excluded, on one line in the text report and as a
  `conductor/gate-excluded` notification in the SARIF log's `conductor` run.
  It never reaches the exit code.
- `--advisory` maps exit 1 to exit 0: a run whose only failure is a blocking
  finding no longer fails. A gate that could not run is unaffected and still
  exits 2, so a crashed install or a missing policy still shows red rather
  than a silent green: this flag changes what a **finding** does, never what
  a **broken gate** does. The report is unchanged, a blocking finding still
  prints with its `BLOCKING` marker, and only the process exit and the
  verdict line's own wording (it says findings were advisory and did not
  block) change. Text output only; the SARIF log has no verdict line to
  change and its `properties.blocking` on each result is unaffected.
- `--project <dir>` runs against that repository instead of the current
  directory, resolved to its git top level the same way the current
  directory already is, so a subdirectory resolves to that repository's top
  level. A relative value resolves against the current directory. A path
  that does not exist, is not a directory, or is not inside a git repository
  is a usage error naming the path and exits 2 rather than falling back to
  the current directory.

Examples, the same ones `conductor run --help` prints:

```
# Run every enabled gate and print one text report.
conductor run

# What the pre-commit hook runs: the index against HEAD, commit-stage
# gates only.
conductor run --staged --stage commit

# A pull-request run: rules from the base ref, and the intent gate measured
# against what the branch changed since it. Needs a clone that has the ref.
conductor run --base refs/remotes/origin/main --trust-base refs/remotes/origin/main

# Write a SARIF log to a file, for a CI step that uploads it.
conductor run --format sarif --output conductor.sarif

# Report blocking findings without failing the run: exit 1 becomes exit 0.
# A gate that could not run still exits 2.
conductor run --advisory
```

`conductor doctor` says whether the installed conductor, dep-guard,
vault-guard and intent-guard are behind the published versions. It installs
nothing, changes nothing and writes no file. It prints one line per tool, and
a last line that says what the window is:

```
conductor 1.3.1 (this command), published 1.4.0: behind. Upgrade: npm install -g @vaultcompass/conductor@1.4.0
dep-guard 0.23.1 (node_modules/.bin), published 0.23.1: up to date.
vault-guard 1.15.5 (PATH): up to date with 1.15.5, a release inside doctor's own 7-day window; the newest release past it is 1.15.4.
intent-guard (not enabled in the policy): installed version not checked.
Published means on npm for at least 7 days: that is doctor's own window, not dep-guard's minAgeDays setting.
```

- **Installed** is the copy `conductor run` would start in this repository:
  the `command` the policy names, else `node_modules/.bin`, else `PATH`. The
  program of each enabled gate is **executed** with `--version`, and killed
  if it has not finished within 10 seconds. For conductor it is the one you
  just ran. It answers for a local run: the Action installs its own versions,
  and a pull-request run does not look in `node_modules/.bin`.
- **Outside a git repository** no policy file is read, not even one in the
  current directory, and the first line says so:

  ```
  No policy was read: this directory is not inside a git repository. So no gate is known to be enabled.
  ```

  Inside or outside is as git sees it, so a `GIT_DIR` or `GIT_WORK_TREE` in
  the environment that points git at a repository counts as inside, the same
  as for `conductor run`.

  dep-guard, vault-guard and intent-guard are looked up on `PATH` only, and
  one that is found is compared as it is in a repository. One that is not
  found is reported as not installed, which here does not change the exit
  code. gitleaks and osv-scanner are listed too, as found on `PATH` (with the
  version they print, when they print one) or not found. Their versions are
  not compared with anything, and they never change the exit code. To find
  that version, each one that is found is executed: `gitleaks version`,
  `osv-scanner --version`.
- **When git does not say whether there is a repository** (git is not
  installed, git reports a refusal, a `.git` entry is in the directory or
  above it and git still says it is not a repository, or the directory is a
  bare repository or a `.git` directory), no policy file is read either. The
  report is the one above with that reason on its first line, and the exit
  code is 2: there may be a policy that was not read.
- **A policy `command` that is not the gate itself** is asked only through
  the script it runs. When the command has the gate's name, or its `args`
  start with a script (`command: /usr/bin/node`, `args: [tools/gate/run.mjs,
  scan]`), what that prints is taken as the gate's version. Any other command
  is a wrapper (`pnpm exec dep-guard`, `node -r ./setup.js ...`, a renamed
  gate program): its own version is not the gate's, so it is not started,
  and the line says `could not look up the installed version`. A script that
  is itself a wrapper is not recognised as one.
- **A gate the policy does not enable**, or has no entry for, is, when there
  is a repository root, listed and nothing more: it is not started, no
  request is sent for it, and it does not count toward the exit code. In a
  repository with no policy file, all three gates are checked.
- **Published** is the newest version, prereleases and deprecated versions
  left out, that has been on npm for at least 7 days. A newer version still
  inside those 7 days is named with the time it clears them, and is never
  what the command tells you to install.
- **The 7 days are doctor's own window**, fixed, with no option to change it.
  It is not dep-guard's `minAgeDays` setting: doctor does not read that
  setting, and changing it does not change what doctor says.
- **The 7 days are measured with this machine's clock.** The lookup fails
  when a version was published later than that clock says it is now, or when
  the `Date` of the answer is more than 24 hours from it. An answer with no
  readable `Date` is used as it is, and a clock that is wrong by less than a
  day moves the window by as much.
- **`ahead`** is only for a version newer than every published stable one. An
  installed release that is itself inside the 7 days is `inside-window`,
  shown above.
- **Any other installed version newer than the published one** is one of
  three, checked in this order. A prerelease is `not comparable`, and does not
  change the exit code. A version deprecated on npm is said to be deprecated,
  and exits 1; no command is printed, and the line says that the published
  version is older and is the newest release past doctor's own window that is
  not deprecated. A version that is not published on npm could not be compared,
  and exits 2. Prerelease versions are not checked for deprecation or for
  being published, so an installed prerelease is reported by the prerelease
  rule whatever the registry says about it.
- **The upgrade command** names an exact version, never `latest`. For a copy
  in `node_modules/.bin` it is a devDependency command for the package
  manager whose lockfile is at the repository root. Otherwise it is the
  README's install command, `npm install -g` and the package, with the version
  added; if you installed the tool globally another way, use that package
  manager with the same version.
- **The lookup** is one GET to `https://registry.npmjs.org` for conductor and
  one for each enabled gate, by its fixed package name. conductor sets two
  headers, `accept: application/json` and `user-agent: conductor`, and sends
  no token; Node adds the transport headers of its own (`host`, `connection`,
  `accept-encoding` and the like). conductor puts nothing about the
  repository, the machine or the installed versions in it. It does not
  go through npm or pnpm and reads no `.npmrc`, so a private registry or mirror configured
  there is not consulted: where only a mirror can be reached, the lookup
  fails and says so. No other conductor command makes this request.
- **A failed lookup** is `could not look up`, with the reason, and never `up
  to date`: no answer within 10 seconds, a connection or DNS failure, a
  status other than 200, or an answer that is not the document expected. An
  installed copy that does not print its version is reported the same way.
  Each tool is judged alone.
- `--format text|json`. The JSON is one line:
  - `version` (1), `checkedAt`, `minimumReleaseAgeDays` (doctor's own window,
    7, not dep-guard's `minAgeDays`), `exitCode`, and `tools`, always these
    four in this order: conductor, dep-guard, vault-guard, intent-guard. Every
    key below is always present.
  - `tool`, `package`, and `state`: `up-to-date`, `inside-window` (installed
    is a published release less than 7 days old), `behind`, `ahead`,
    `not-comparable` (a prerelease newer than the published version),
    `deprecated` (newer than the published version, and deprecated on npm),
    `not-installed`, `not-enabled` (the policy does not enable the gate; every
    key below is null) or `could-not-look-up`.
  - `installed`, the version, or null. `source`: `node_modules`, `path`,
    `policy`, `running` (the conductor you ran, when it is not in this
    repository's `node_modules`), or null when nothing was found. `policy`
    with `not-installed` means the policy's `command` names no file.
  - `published` and `publishedAt`, or null when the lookup failed.
  - `insideWindow`: `version`, `publishedAt` and `clearsAt` of the newest
    version when it is still inside doctor's own window, else null.
  - `upgradeCommand`, for `behind` and `not-installed`, else null.
  - `failure`: `reason` and `detail`, or null. `reason` is `timed-out`,
    `unreachable`, `bad-status`, `too-large`, `unexpected-body`,
    `invalid-version`, `missing-publish-time`,
    `clock-or-registry-time-wrong`, `no-version-old-enough`,
    `installed-version-unreadable` or `installed-version-not-published`
    (newer than the published version, and not published itself). A
    tool that is not installed and whose lookup failed is `not-installed` with a `failure`.
  - `policyNotRead` and `externalTools`, two more top-level keys, are there
    only when no policy was read for want of a repository. `policyNotRead` is
    `reason` (`not-a-git-repository`, `git-directory`, `git-not-found` or
    `git-could-not-tell`) and `detail`. `externalTools` is gitleaks, then
    osv-scanner, each with `tool`, `found`, and `version` or null.
- **Exit codes**, over conductor and the enabled gates: 0 when every one is up
  to date, inside the window, ahead or a prerelease that is `not-comparable`;
  1 when at least one is behind, deprecated or not installed; 2 when any is
  `could-not-look-up` or has a `failure`, when git did not say whether there
  is a repository, or when the command could not run (a policy file that does
  not parse, an unknown option or `--format`). 2 wins over 1, and 1 over 0.
  Outside a git repository the codes are the same, over conductor and the
  three gates, except that not installed alone is 0.

Examples, the same ones `conductor doctor --help` prints:

```
# One line per tool. Exit 0: nothing to do. 1: one is behind, deprecated
# or not installed. 2: a version could not be checked. Outside a git
# repository no policy is read, and a gate not installed does not count.
conductor doctor

# The same facts as one line of JSON for a script.
conductor doctor --format json
```

### Exit codes

These are the exit codes of `conductor run`.

- **0** every enabled gate ran and none blocked.
- **1** every enabled gate ran and at least one blocked.
- **2** conductor could not give a result. Every case, from the code
  (`composeExitCode` in `src/exit-codes.ts`, the reasons in
  `CouldNotRunReason` in `src/gate-runner.ts`, and the `run` action in
  `src/cli.ts`):
  - an enforced gate could not run. Its binary is missing
    (`binary-missing`), or a `command` the policy names is
    (`configured-command-missing`); it could not be started
    (`spawn-failed`); it exited with a code that is not one of its verdicts,
    such as its own could-not-run code, or was killed by a signal, or an
    external tool exited clean but logged an error (`gate-error`); its
    output could not be read, such as exit 1 with nothing parseable on
    stdout, which is what a rejected config file looks like from two of the
    three family gates (`unparseable-output`), or a tool that writes a
    report file wrote none (`report-missing`); conductor stopped it at its
    time limit (`timed-out`, see `timeout-seconds` in
    [the policy file](policy-file.md)); or conductor did not run it: the run
    could not be prepared for it, such as a base ref that does not resolve
    or a contract that would not import (`preparation-failed`), the
    installed build is older than conductor supports
    (`gate-version-unsupported`), the checkout is too shallow for a history
    gate (`history-shallow`), the vulnerabilities gate cannot judge a
    lockfile the head emptied or removed (`lockfile-emptied`,
    `lockfile-emptied-unverified`), and, on a pull request or under the
    Action's version pin, `trust-base-unverified`, `gate-program-refused`,
    `version-skew` and `version-unverified`. A gate with `enforce: false`
    that could not run does not raise the exit code, except for the
    refusals listed under `enforce` in [the policy file](policy-file.md),
    which are exit 2 whatever `enforce` says.
  - a refused trust base, where no gate runs at all: the ref does not
    resolve, is ambiguous, starts with a dash or is HEAD itself, the base
    policy cannot be read or does not parse, or the base has no policy and
    the run is not a [proposal](#a-proposal) (including every refused
    proposal). In GitHub Actions, a pull-request job (`GITHUB_BASE_REF` set)
    run without `--trust-base` is refused the same way.
  - a usage error: an unknown option or value (`--gate`, `--stage`,
    `--format`), `--adoption-proposal` with `--staged` or without
    `--trust-base`, `--text-report` without `--format sarif`.
  - no run could be set up: no `.guardrails.yaml` in the working tree on a
    run without a trust base, or one that does not parse; the directory is
    not in a git repository, or `--project` does not resolve to one; on a
    trust-base run, the git conductor would pin, or the temporary directory
    it would use, is inside the repository.
  - the report could not be written: `--output` or `--text-report` names a
    path that cannot be written, or a `--text-report` path that is a
    symbolic link. A text report already written by that run is removed.
  - any other error inside conductor itself, reported as one line on stderr.

  `--advisory` never changes an exit 2. `conductor init` has its own two
  codes: 0 when the result is ok and 2 when it is not (see `--json` above).

A proposal run (below) is the one run whose exit 0 does not mean the first
line: it exits 0 when the gates the proposed policy enforces all ran,
whatever they found, and 2 when one of them could not run.

### A proposal

A pull request that adds the first `.guardrails.yaml` to a branch cannot be
judged by that file: on a pull-request run every rule comes from the base,
and the base has none. With `--adoption-proposal` conductor runs the policy
the pull request adds anyway and reports the result as a proposal.

What is taken from the proposed policy is `enabled`, `stage` and `enforce`,
read from the committed file at `HEAD`, never from the working tree. Every
other key (`command`, `args`, `options`, `timeout-seconds`,
`present-on-base`, `report.format`) is the product default, and the report
lists each one the file sets as proposed and not applied. Each gate is
still handed the trust base, so a gate's own control files in the pull
request are not applied either. `--preview` is ignored on a proposal.

What it prints: the verdict token `proposal (N)`, or
`proposal-nothing-checked` when no gate ran or none that ran checked
anything; on line 3, `proposal: no .guardrails.yaml on the base branch, so
nothing here was enforced; N would block once this policy is on the base
branch`; the blocking findings by name under `would block once the policy
is on the base`; and a closing sentence that begins `verdict: exit 0,
proposal, not a verdict`. N counts blocking findings on the gates the
proposed policy enforces, exactly as `blocked (N)` does. The full report is
printed with or without `--verbose`. `--advisory` changes nothing on a
proposal. In the SARIF log the umbrella's run carries
`properties.trustBase.proposal` (`{ "reason": "no-policy-on-base" }`) and a
`conductor/proposal-run` notification at level `warning`, and every result
has `properties.proposal: true`.

When a gate the proposed policy **enforces** could not run, the run is not
a proposal: it exits 2 with `could-not-run`, like any other run, and prints
no `proposal:` line. A gate with `enforce: false` that ran and failed, or
timed out mid-scan, does not change the exit code, as on every run: the run
is still a proposal, the gate is not counted in N (so the token is
`proposal (0)` when nothing else would block), and the closing sentence
names the gate that could not run. What conductor refuses before a gate has
judged anything is exit 2 whatever `enforce` says, here as on every run with
a trust base: the list is under `enforce` in
[The policy file](policy-file.md).

A proposal is refused, and the run exits 2 as it does without the flag,
unless all of the following hold. Each refusal says which one failed.

- The policy file is absent from the trust base, and no file at the root of
  the trust base has that name in another case or spelling.
- The committed policy file at `HEAD` is a regular file and parses.
- The repository is not shallow (`fetch-depth: 0`).
- No merge base of the trust base and `HEAD` carries a policy file. When
  one does, the pull request inherited the file and the base has dropped it
  since.
- No commit on the first-parent history of the trust base added, changed or
  removed a policy file. A base branch that had a policy and lost it does
  not get a proposal from a later pull request: the policy has to be landed
  on the base branch by someone allowed to merge without this check.
- No `GIT_` environment variable is set other than
  `GIT_NO_REPLACE_OBJECTS`, `GIT_GRAFT_FILE`, `GIT_TERMINAL_PROMPT`,
  `GIT_CONFIG_COUNT` and its `GIT_CONFIG_KEY_n` and `GIT_CONFIG_VALUE_n`,
  and the identity and date variables `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`,
  `GIT_AUTHOR_DATE`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` and
  `GIT_COMMITTER_DATE`. Any other can change what git reads, and "the base
  has no policy" is the answer the exit code rests on.

On every run, with or without the flag, each git command conductor runs
itself is given `core.useReplaceRefs=false` and `core.commitGraph=false` on
its command line, so no configuration file, no `GIT_CONFIG_COUNT` entry and
no `GIT_CONFIG_PARAMETERS` value can make it read a replace ref or a
commit-graph file in place of a commit's own tree and parents. The command
line is read after both environment channels. `GIT_NO_REPLACE_OBJECTS`
alone does not do that: git lets configuration turn replacement back on
over it. A gate conductor starts cannot be given that command line.
src/git.ts#gateChildEnv appends `core.useReplaceRefs=false` as one more
numbered entry after the caller's own, which outranks configuration files,
and appends `core.useReplaceRefs=false` and `core.commitGraph=false` to
`GIT_CONFIG_PARAMETERS`, which git reads after the numbered entries. A `-c`
on a gate's own git command line still outranks both.
`GIT_TEST_COMMIT_GRAPH` is removed from the environment of conductor's own
git calls, from the fetch step, and from the environment of a gate
conductor starts, because that variable turns the commit-graph file on over
`core.commitGraph=false`. A gate started without conductor does not get
these pins.

Not covered: a base branch force-pushed back to a commit older than its
first policy, and a policy that only ever existed on a side branch (added
there and removed again before or by the merge into the default branch).
Both take write access to the default branch; protect it against force
pushes. Also not covered: a git directory, a home directory or a job
environment that something earlier in the job could write to. A gate
started on its own still makes its own git calls, and does not get the
environment pins above.

Two more fixed lines, on runs that are not proposals. `no-policy: this
workflow checks nothing until .guardrails.yaml is on the base branch; run
conductor init and merge it` is line 3 of a refused pull-request run where
neither the base nor the pull request has a policy file (exit 2), and a
push run in Actions with no policy file appends it to the step summary.
`policy-removed: this pull request deletes .guardrails.yaml; once merged,
nothing is enforced on the base branch and every pull-request run is
refused until a policy is back on it` is printed on a pull request that
deletes the file; that run is still judged by the base branch's rules.

The external gates' exits are read per tool. gitleaks exits 1 for an error
as well as for a leak, so the umbrella hands it `--exit-code 3`: 3 is a leak
(blocked), 1 is could-not-run. gitleaks also exits 0 with an empty report
when git itself fails (a base ref the checkout never fetched), so a clean
exit that logged an `ERR` line is could-not-run too, never a pass. A
gitleaks exit with no report file behind it is could-not-run. osv-scanner is
handed every tracked lockfile by name, at any depth, never under
`node_modules`: `package-lock.json`, `npm-shrinkwrap.json`,
`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `go.mod`, `poetry.lock`,
`Pipfile.lock`, `uv.lock`, `pdm.lock`, `Cargo.lock`, `Gemfile.lock`,
`composer.lock`, `gradle.lockfile`, `packages.lock.json`, `mix.lock`,
`pubspec.lock`, `Package.resolved`, `conan.lock`, `renv.lock`,
`packages.config`, `buildscript-gradle.lockfile`, `gems.locked`,
`pylock.toml`, `cabal.project.freeze`, `stack.yaml.lock` and
`verification-metadata.xml` inside a `gradle` directory, and pip
requirements files (`requirements.txt`, `requirements-dev.txt`,
`requirements_test.txt`, `requirements.prod.txt`, `dev-requirements.txt`)
whose every requirement, includes followed, is pinned with `==`. `go.sum`
is never handed over: osv-scanner reads `go.mod` for Go. A requirements
file with an unpinned line, or an include that is missing, untracked or
outside the repository, is not scanned and is named in a
`conductor/requirements-not-scanned` note with the line that stopped it,
because any version osv-scanner reported for it would be a guess.
Requirements files are scanned with `--no-resolve`: direct requirements
only, as written, and the report says so per file. On a pull request a
requirements file that is pinned on the base stays scanned even when the
pull request adds an unpinned line to it. When the repository tracks none
of these, osv-scanner is not spawned at all and the gate is reported clean
with a `conductor/nothing-to-scan` note, so a docs-only repository is not
red on every pull request. The note says that nothing was scanned and names,
each under its kind of file, the tracked files that were not handed to
osv-scanner, which is handed lockfiles only (a
`pyproject.toml`, a `go.sum`, a `Dockerfile`, a workflow, a `package.json` with
no handed JavaScript lockfile in its directory or an ancestor, or a requirements
file the pin check left out), so a green gate is not read as a scan of
them. A `go.mod` or a pinned requirements file is handed over and so is
never on that list. It says nothing about what other gates read. When
other lockfiles WERE handed over, the same list (a `Podfile.lock` beside a
scanned `mix.lock`, say) is printed as a `conductor/manifests-not-handed`
note under the gate instead, and the ecosystems that list leaves uncovered
are named on a line of their own directly under the report's count line
(`not-covered: vulnerabilities (osv-scanner): Python (no lockfile)`) and
under the gate's section header, leaving out workflow and container files
and any manifest a handed lockfile of its own ecosystem (in its directory
or an ancestor) covers. The gate's own line is unchanged. Its 1 is
blocked. Its own 128 ("no package sources found") on lockfiles it WAS
handed means they parsed to no packages; that is clean too, with a distinct
`conductor/lockfiles-empty` note naming the files. When some handed
lockfiles had packages and one had none (a lockfile rewritten to `{}` beside
others), the same note names the empty one and the `lockfiles` line marks it
`[no packages read]`; the verdict over the other files is unchanged. That
naming reads osv-scanner's own per-file count, which it prints at its
default verbosity. Lockfiles inside git
submodules are never listed. In a sparse
checkout a tracked lockfile that is not on disk is still handed over and
osv-scanner exits 127 on it, a false could-not-run that fails closed. Any other osv-scanner exit
(127 is its error code) is could-not-run. A gitleaks older than 8.19 or an
osv-scanner older than 2.0 is could-not-run, naming the floor.

The vulnerabilities gate raises five more notes of the same kind, none of
which ever reaches the exit code.
`conductor/requirements-direct-only` is one note per requirements file handed
over, saying that only the requirements as written are scanned and no
transitive package is (on a pull request it adds that the file is newly pinned,
or that it is scanned under the base's pin). `conductor/requirements-not-pinned`
is raised when a requirements file has an unpinned line on the head but is
still scanned, because its copy on the base is pinned or could not be read; it
names the lines and says they are read as written. `conductor/option-overridden`
is raised when the policy file sets `options.no-resolve` and a requirements
file is among those handed over: the option is not passed, because those
files are always scanned with `--no-resolve`.
`conductor/lockfile-no-longer-scanned` is raised on a pull request, once per
lockfile the base tracks and the head does not (deleted, moved, or renamed to
a name the matcher does not take); it says the file is no longer scanned and
that the removal is visible in the diff. `conductor/base-comparison-unavailable`
is raised when a lockfile's findings could not be compared with its copy on the
base (the temporary directory is inside the repository, or the base copy is
unpinned or unreadable): it names the files and the reason, and every finding
there counts as introduced.

When an osv-scanner advisory blocks and lists a fix, the text report adds,
once under that gate's findings, how to clear it: raise the package in your
own manifest; or, when another package brings it in, upgrade that package or
pin the fixed version with the override field of the package manager that
wrote the lockfile (`overrides` for npm and bun, `overrides` in
`pnpm-workspace.yaml` or `pnpm.overrides` in `package.json` for pnpm,
`resolutions` for yarn); or, when neither can be done yet, an
`[[IgnoredVulns]]` entry in `osv-scanner.toml`, which stops the advisory
blocking while the vulnerable version stays installed and, on a pull
request, counts only once it is on the base branch. The lines are built from
the lockfile's name and the fix osv-scanner listed. osv-scanner does not say
whether a package is direct or transitive or what brings it in, and
conductor reads no lockfile to find out, so the lines give both routes and
name the command that shows which applies (`npm explain`, `pnpm why`,
`yarn why`). They are words only: no count, SARIF field or exit code reads
them.

A run that scanned nothing says so. When dep-guard or vault-guard exits
clean with no finding and examined nothing, the gate carries a
`conductor/nothing-scanned` note that says why, in one of two ways. On
`run --staged` with nothing staged (git reports no staged change), each of
the two gates was handed an empty staged set:
`nothing is staged, so dep-guard --staged had nothing to scan`. And whenever
vault-guard's own output says it scanned 0 files, staged or not:
`vault-guard reported 0 files scanned, so nothing was scanned`. vault-guard's
own count outranks the index, so a count above 0 is never called nothing.
dep-guard with a deny list is never called nothing either: it judges the
list against every declared dependency on every run, an empty staged set
included, and its output says a list applied (`run.deny`).
The note is in the gate's section of the text report; the head block ends
with a fixed line (`nothing-scanned: nothing is staged, so N gate(s) run on
the staged set had nothing to scan`, or `nothing-scanned: N gate(s) reported
0 files scanned`), after the gate lines, the named findings and the
`control-changes:` pointer line when there is one, which the Action copies to
the job summary; the gate's line there ends `, checked nothing`; the closing
verdict sentence names the gate; the job log line says `ok, nothing
scanned`; and the SARIF log carries the note as a notification with `reason`
`staged-set-empty` or `zero-files-reported`. Such a run never prints the
one-line clean summary. When every gate that ran was handed an empty staged
set and there is nothing else to say (no finding, no other note, no skipped
or left-out gate), a run without `--verbose`, such as the hook's, prints one
line instead:
`conductor: nothing staged, so nothing was scanned. N gate(s) ran: ... Exit
0. Re-run with --verbose for the full report.` On that run `--verbose`, and
the `--text-report` copy with or without it, give the full report with the
token `nothing-checked`. Every other such run prints the full report, whose
token is `nothing-checked` only when every gate that ran checked nothing and
`pass` when another gate did check something. The note
itself never reaches the exit code and no finding is added or changed: a
run whose only gates scanned nothing exits 0, and a sibling gate that blocks
still makes the run exit 1. It is not raised for a gate that blocked or
found something, for the other three gates, or when git cannot say what is
staged. "Staged" is what git reports against the index the commit is made
from (`GIT_INDEX_FILE` when set, as `git commit -a` sets it), with
submodule changes always counted, whatever `.gitmodules` says.

`run --advisory` maps exit 1 to exit 0. It never touches exit 2: a gate that
could not run is a different failure from a blocking finding, and advisory
mode exists to leave that one alone. See
[Running the gates as an advisory check](../README.md#running-the-gates-as-an-advisory-check).

### The verdict token

The text report carries one more line: `verdict-token: <token>`, the **second
line**, directly under the version line (the closing `verdict:` sentence is
unchanged). It is a label for the umbrella's own exit decision, in a closed
set, so a person or a script can read the state without parsing a sentence.
It decides nothing and never overrules a gate: it is derived from the exit
code and the `enforce` flags the run already had.

Under the token the full report carries its head block: any fixed line
about the run as a whole (described under `pass` below, plus a
`trust-base:` line on a refused run and a `new in this pull request:` count
when the vulnerabilities gate compared with the base), then one line per
gate, `gate <role> (<product> <version>): ran, exit N, M blocking` or `did
not run (<reason>)` or `skipped (<why>)` or `disabled (enabled: false)`,
then `findings: T (B blocking)` and under it the first ten findings that
block, by name, each starting `finding: BLOCKING `, then `and N more
blocking` (when none blocks the count line stands alone). Each field of a
`finding: BLOCKING` line (product, rule, place, message) is one line of
printable ASCII, capped in length with a `...` marker: a backtick prints
as a plain apostrophe (since 1.2.2, issue 262; before, as the six
characters `\u0060`), an angle bracket, an ampersand and every character
outside printable ASCII as a `\uXXXX` escape, and `::` and `##[` are
broken up with a space. The gate's own section of the report keeps the
gate's text. The Action
copies those lines to the job summary and the pull request comment leads
with them, under a short summary built from the same lines and from every
line of the report down to its verdict sentence, each of a closed list of
shapes, with the gate sections' notes in two closed lists of note ids and
the count line checked against the gate lines' blocking counts and the
sections' reported finding lines (README,
"The report as a pull request comment"); the text report itself is
unchanged. On a run that read its rules from a trust base the head block
ends with one more line,
`control-changes: count at report line A; N proposed, at report lines F to L; verdict at report line V`,
which says where in this report the control-change count line, the
`proposed` lines and the closing verdict sentence are; the Action reads
those lines by number for the job summary instead of looking for them.
The pointer is for the Action, not for a reviewer: it stays in the text
report, which is what the Action reads, the job summary never shows it,
and the pull request comment leaves that one line out of the full report it
collapses (since issue 264), so the line numbers it names count lines of
the report file, not of the comment. On
a blocked run (exit 1, or exit 1 that `--advisory` turned into 0) the head
block then ends with one line per gate that blocked,
`next-step: <role> (<product>) blocked. Full report: add --gate <role> --verbose to the same command. Where to record a reviewed finding: <address>`.
"The same command" because the blocked run may have had `--staged`,
`--trust-base` or `--base`, and a run without them is a different run. The
address is an anchor that does not change with the section's number, above
section 6 of the
[adopter runbook](adopter-runbook.md#record-reviewed-findings),
which says for each gate where a reviewed finding is recorded and links
that gate's own documentation. The Action writes a line per gate to the job
summary under the named findings, with the same gate and address but
pointing at the SARIF log (and, on a pull request event, the pull request
comment) for the full report, since a workflow cannot add flags to the
command the Action ran.
They are words only: a gate that is not
enforced, and a run that could not run, have none.
Last of all, after the pointer line and the next-step lines when there are
any, come the `nothing-scanned:` lines when a gate ran clean and scanned
nothing (above); a blocked run can carry both, when one gate blocked and
another checked nothing. They are last so that an Action of 1.1.0 or
earlier, which stops reading the head block at the first line it does not
know, still copies every gate row, finding and control change; the Action
copies them only there, directly above the count line. The
`conductor run:` count line follows the head block.

Every line of the text report is one line: a control character, a line
break or a Unicode line separator in text a gate or the repository supplied
(a file name, a package name, a message) is printed as a space, and in a
path or a package name as a `\uXXXX` escape. SARIF keeps the characters.

- `pass`: exit 0, and no gate, enforced or not, has a blocking finding or
  could not run. Under `present-on-base: report` a `pass` can carry known
  vulnerabilities already on the base branch, reported and not blocking;
  the report's third line then says `present-on-base: N reported, not
  blocking`, the verdict sentence says the same, and the Action copies that
  line to the job summary under the token. When the intent gate's spec was
  chosen weakly, differently than before 0.11.0, or not at all because of a
  tie or a branch 0.10.0 bound, the line after the token (after the
  present-on-base line, when there is one) is one of four fixed
  `intent-spec:` lines naming no branch or file, and the Action copies that
  one too.
- `nothing-checked`: exit 0, but nothing was checked. Either no gate ran at
  all (none is enabled, or every enabled one was deferred to a later stage,
  had nothing to judge, or was skipped), or every gate that ran examined
  nothing: the vulnerabilities gate with no lockfile it reads, the intent
  gate with no contract to check against or an empty change set, which it
  ran on without judging any path, or dep-guard (with no deny list) or
  vault-guard on an empty staged set, or vault-guard with 0 files scanned
  (`conductor/nothing-scanned`). The second case was `pass` in
  0.8.x, the empty change set was `pass` through 0.17.x, and the nothing-scanned case was `pass` through 1.1.0. The exit status is unchanged, since nothing failed, but this is not
  a pass: nothing was verified. In the Action the `verdict` output carries
  this token, so a workflow can tell it apart from `pass`.
- `advisory-blocked (N)`: the run would have exited 1, and `--advisory` made
  it exit 0. N is the blocking findings on enforced gates.
- `unenforced-findings (N)`: exit 0, but a gate with `enforce: false` had
  blocking findings or could not run. N counts those findings plus those
  gates. Exit 0 here is not a pass, and the token says so. Not every
  could-not-run of such a gate lands here: on a pull request, and under the
  Action's version pin, what conductor refuses before the gate has judged
  anything is `could-not-run`, exit 2, whatever `enforce` says (the list is
  under `enforce` in [The policy file](policy-file.md)).
- `blocked (N)`: exit 1. N as for `advisory-blocked`.
- `could-not-run`: exit 2, a refused trust base included.
- `proposal (N)` and `proposal-nothing-checked`: exit 0 on a
  [proposal](#a-proposal) run, where nothing was enforced. N is what would
  block once the proposed policy is on the base branch. Neither is a pass,
  and in the Action the `verdict` output carries the token so a workflow can
  tell them apart from one.

When several apply the order is `could-not-run`, then a proposal token on a
proposal run (which has no other), then `blocked` or
`advisory-blocked`, then `unenforced-findings`, then `nothing-checked` (no gate
ran, or none that ran checked anything) or `pass`. A run with
`--advisory` whose only blocking findings sit on an unenforced gate is
`unenforced-findings`, not `advisory-blocked`, because the flag did nothing
there. A gate skipped for want of a contract does not by itself move the token
off `pass` when another gate ran and checked something; when no gate ran, or
every gate that ran checked nothing, the token is `nothing-checked` and the
verdict sentence says "nothing was checked". A
gate that exited non-zero with no finding marked blocking counts as one in N,
so a state that is not a pass never prints a count of zero. The one-line
summary of a clean, non-verbose run has no token line, since it is one line by
design. `conductor run` also prints the token on its job-log line,
`conductor run: 4 gate(s), 1 finding(s); verdict-token advisory-blocked (1); sarif report written to conductor.sarif`.
