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

For a new policy file init prints one line per gate: where it was found, or
that it was not and where it was looked for. It warns, without changing the
exit code, when:

- no gate was found, so every gate in the file is off and a run checks
  nothing and exits 0. The file is never rewritten: after installing the
  gates, delete it and run init again, or set `enabled: true` by hand;
- `dependencies` or `secrets`, the two roles that run at commit by default,
  is off, runs at a later stage, or has `enforce: false`, so that
  conductor's hook prints what it finds and does not stop the commit;
- the file that is already there switches off a gate that is installed;
- with `--hook`, an enabled gate at stage `commit` is not found: the hook
  blocks every commit until it is installed (an unenforced one is skipped
  instead, which is said without `--hook` too for the two roles above);
- `--adopt` replaces a hook, once for each gate in it, with the `command` and
  `options` the policy file has for that gate;
- it is running on Windows, which is not supported yet.

- `--hook` also writes one pre-commit hook running every enabled gate whose
  stage is `commit`. Without it, init writes only the policy file and the
  manifest, conductor checks no commit (unless an earlier `--hook` run left
  its hook there), and no hook or hook manager below can
  refuse anything. `.git/hooks` is never part of a clone, so a hook one checkout has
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
  second invocation of a gate that is already hooked. It is refused
  (`adopt-would-drop-gate`) unless the policy file has every gate that hook
  runs enabled, enforced and at stage `commit`: otherwise a commit one of
  them stops today would go through. One hook can run two gates
  (`intent-guard hook install --with-vault-guard`, or a line added by hand);
  they are found by the name of the gate's command on a line of the hook that
  is not a comment, so one started from a script the hook calls, or under
  another name or path, is not seen.
  An intent-guard hook is refused under the policy init writes, where the
  intent gate runs at `ci`; that policy also has `require-frozen: false`,
  which lets a commit with no contract through and has to go too. What
  `--adopt` does not check is settings: the gate then runs with the `options`
  and `command` of the policy file instead of the old hook's command line, so
  a policy with, say, `fail-on: none` lets through what the old hook stopped.
  Init prints them in a warning and does not compare them. Any other command
  in the old hook is replaced with it; `--revert` restores the whole hook. A hook the umbrella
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
  stderr. Each refusal is an entry in `conflicts` with a `reason`; the two
  about the policy are `no-commit-stage-gate` (no gate would run at commit, or
  the file does not parse) and `adopt-would-drop-gate`. When the hook was
  refused, `hookRefused` is true and `hookRefusal` carries `hookInPlace` (a
  hook that is not blank is on disk already, and was not changed) and
  `policyParses`. With `--hook`, once init has settled where the hook goes, the
  result carries `hookRuntime`, what the hook records or would have recorded:
  `recorded: true` with the `node`, `entry`, `bin`,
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
  absent otherwise. A hook refused
  before its place is settled (`hooks-path-outside-repository`,
  `linked-worktree`, `generated-hook`, `managed-hooks`) carries no
  `hookRuntime`; every other refused hook does, though nothing was written,
  so read `hookRefused` first.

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
manager's generated hook, a managed hook somebody has edited, a linked
worktree, a policy file under which no gate runs at commit or that does not
parse, or an `--adopt` that would drop a gate), it still writes the policy file (when there is none yet) and the
manifest, exactly as a run without `--hook` would, prints what it wrote and
then what it refused and why, and exits 2:
the hook the command was asked for is not there. Once the refusal is dealt
with, `conductor init --hook` again adds only the hook.

The refusal about the policy (`no-commit-stage-gate`) is asked of the file as
init leaves it, before the hook file is looked at. So it is reported beside a
foreign hook in the same run, and it also answers a re-run over conductor's
own hook after the policy changed: that hook is left where it is, and init
says that it is installed and that each commit runs no gate (or, under a file
that does not parse, that it refuses every commit). When the manifest had
lost that hook and the hook is unedited, the same run puts the record back,
so `--revert` can remove it. Init cannot see the
policy file of another linked work tree, which the one hook also serves.

The refusals that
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

**Adding conductor to a hook you already have.** Two things have to hold.
conductor runs after every command that changes or stages files (lint-staged,
a formatter, a code generator), or what they stage is committed unchecked.
And every check already in the hook still stops the commit: a hook's exit
status is its last command's, so a check with conductor after it no longer
does so by itself.

- In a `sh` hook, a tracked `.husky/pre-commit` included, leave your own
  lines as they are and put them in parentheses, with the `(` below the `#!`
  line and conductor on the last line, directly below the `)`:

  ```sh
  #!/bin/sh
  export PATH="$HOME/.local/bin:$PATH"
  (
  npx lint-staged || exit 1
  exec npm test
  )
  [ $? -eq 0 ] && conductor run --staged --stage commit || exit $?
  ```

  The hook refuses every commit it refused before, whatever is between the
  parentheses: `set -e`, `exec`, `exit`, `if` blocks, loops, functions and
  traps do there what they did without them.

  - Keep the `#!` line first. With the `(` above it, git runs the hook with
    `sh` whatever the line names, and a check written for bash can stop
    checking without a word.
  - Keep any line that sources `husky.sh` or sets `PATH` above the `(`, and
    that includes a line that loads a version manager (nvm, fnm, volta,
    asdf), which sets `PATH` without naming it. A `PATH` set between the
    parentheses is gone again below them, so conductor may not be found,
    which refuses the commit, or a different install of it may run. husky 8
    runs the hook a second time from its `husky.sh` line, so a command above
    that line runs twice.
  - Do not write `) || exit $?`. That switches `set -e` off for every line
    between the parentheses, and a check that stopped the commit no longer
    does.
  - Put nothing but a blank line or a comment between the `)` and the last
    line. Any command there, an `echo` included, replaces the status the last
    line reads, and a commit your own check refused goes through.
  - A hook with no command in it, only comments below the `#!` line, has
    nothing to wrap, and empty parentheses are a syntax error that refuses
    every commit. Add `conductor run --staged --stage commit` alone, without
    the parentheses. init's message is the same for such a hook.
  - An early guard such as `[ -n "$CI" ] && exit 0` between the parentheses
    skips your own lines only, and conductor still runs. Above the `(` it
    skips conductor too.
  - A check that did not stop the commit before still does not. Without
    `set -e` that is any command but the last one, unless the hook handles
    the failure itself, as the example does with `|| exit 1`.

- In a one-line entry (simple-git-hooks, yorkie), join it on the end with
  `&&`:

  ```json
  { "simple-git-hooks": { "pre-commit": "npx lint-staged && conductor run --staged --stage commit" } }
  ```

  If the entry uses `exec`, `exit` or `set -e`, put it in parentheses and
  join it this way instead. With `&&`, conductor never runs after an `exec`
  or `exit`, and `set -e` is off inside a block or function that ends the
  entry:

  ```json
  { "simple-git-hooks": { "pre-commit": "(npx lint-staged); [ $? -eq 0 ] && conductor run --staged --stage commit || exit $?" } }
  ```

  If the entry ends in a comment, take the comment out first: conductor
  would never run, and nothing would say so.

Then make a commit and check that its output shows a line that starts
`conductor`. On a commit that your own check stops first there is none:
conductor has not run.

**husky before version 5** takes its hooks from its own configuration
(`husky.hooks` in package.json for husky 1 to 4) and never runs
`.husky/pre-commit`. Where `core.hooksPath` is not set, init reads the husky
range in package.json. Below 5 it still writes the file, and says that
nothing runs it and what to do; when the range does not name one major
version (`latest`, `>=4`, `catalog:`) it says it could not tell. The refusal
of a `.husky/pre-commit` of your own says the same, and so does the
`installed but inactive` line below.

When a hook an earlier init wrote is still there but git runs its pre-commit
hook from another directory, usually because `core.hooksPath` was set since,
or git skips the hook because it is not executable, init (with or without
`--hook`) and `conductor run` say so in one line that starts `the pre-commit
hook conductor init wrote, <path>, is installed but inactive` and ends with
what to do. Neither changes git config or moves the hook. `conductor run`
prints it on stderr, after the per-gate lines, and not at `--stage ci` or
with `--trust-base`; the report and the exit code are the same with it as
without it. `conductor init --json` carries it in `notes`.

When no gate is enabled at commit, `conductor run --stage commit` adds a line
on stderr that starts `conductor: this commit was checked by no gate` and
says why, with the same report and exit code as before. It is not printed
with `--trust-base`, or with `--gate`, which chose the gates.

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
  pull-request run passes both: `--base` decides which paths the
  intent gate judges, `--trust-base` decides whose rules are used and is what
  the dependencies, history and vulnerabilities gates compare with. When
  `GITHUB_BASE_REF` is set, an explicit `--trust-base` is accepted only when it resolves to the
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
  fix 4.17.21"). osv-scanner lists one advisory under each database's id
  (a GHSA id and a GO or RUSTSEC id that name each other as aliases), and
  each id is a finding of its own, with its own rule id; when that happens
  the gate's facts line carries `findings-alias-merged N`, how many findings
  are left once such ids are counted together, per package, version and
  lockfile. It is not the number of distinct advisories, or of
  `osv-scanner.toml` entries a backlog needs: one advisory at two versions
  of a package, or in two lockfiles, counts two. It is a count only: every
  finding and every other count is left as it is. A gitleaks finding shows
  its short commit, the fingerprint `.gitleaksignore` takes, and the full id
  of every other commit it is "also in". With or without `--verbose`, one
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

### Exit codes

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
itself is given `core.useReplaceRefs=false`, `core.commitGraph=false` and
`safe.bareRepository=explicit` on its command line, so no configuration file, no `GIT_CONFIG_COUNT` entry and
no `GIT_CONFIG_PARAMETERS` value can make it read a replace ref or a
commit-graph file in place of a commit's own tree and parents. The command
line is read after both environment channels. `GIT_NO_REPLACE_OBJECTS`
alone does not do that: git lets configuration turn replacement back on
over it. A gate conductor starts cannot be given that command line.
src/git.ts#gateChildEnv appends `core.useReplaceRefs=false` as one more
numbered entry after the caller's own, which outranks configuration files,
and appends all three to
`GIT_CONFIG_PARAMETERS`, which git reads after the numbered entries. A `-c`
on a gate's own git command line still outranks both.
`GIT_TEST_COMMIT_GRAPH` is removed from the environment of conductor's own
git calls, from the fetch step, and from the environment of a gate
conductor starts, because that variable turns the commit-graph file on over
`core.commitGraph=false`. A gate started without conductor does not get
these pins.

The repository is the one a `.git` entry names. git can also read a directory
of ordinary files as a repository when it holds `HEAD` with `objects` and
`refs`, or with a `commondir` file. `conductor run` and `conductor init` stop
with exit 2 when the working directory or `--project`, or a directory between it
and the nearest `.git`, holds `HEAD` with `refs` or `commondir`, and name it. Run
conductor from the root of the checkout, or remove those files.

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
blocking` (when none blocks the count line stands alone). When the list is
cut the count line ends `, the first K:`, and K and N both count findings,
so K and N add up to B: an osv-scanner line that says `2 lockfiles` is one
line and two findings, so K can be above the number of lines (ten lines,
`the first 11`). K is never over 999: fewer lines are named instead, and
when one line alone stands for more, K is 999 and N is the rest of B. Each field of a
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
enforced, and a run that could not run, have none. A run that could not run
(exit 2, not a refused one) says what to do in its last lines instead,
outside the head block: after the closing verdict sentence, and after the
preview under the proposed rules when there is one. First one line per
enforced gate that could not run,
`what to do: first, <role> (<product>) could not run, and its section above the verdict says why. Fix that and run the same command again: until it runs, nothing here is a clean result.`
(a second such gate's line starts `what to do: next, `, and only the last of
them says to run the command again),
then one per enforced gate that blocked beside it,
`what to do: then, <role> (<product>) reported N blocking finding(s), and that stands whatever the gate that could not run says once it runs. Full report: add --gate <role> --verbose to the same command. Where to record a reviewed finding: <address>`.
No line there says the rest of the run is clean. The Action's job summary
and job log do not carry these lines; the pull request comment has them in
its folded full report. The "existing findings"
section is still printed on exit 1 only.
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
- `could-not-run`: exit 2, a refused trust base included. The Action's
  `verdict` output is also `could-not-run` when a step before the gates
  failed (a refused input, the install, the signature audit, the fetch of the
  base branch): no gate ran, `conductor run` was never started, and that
  step's own failure is what fails the job. And when the installed conductor
  failed its help request and its run then exited with a status other than 0
  or 1, as one that the system cannot start does (126 or 127). One that
  starts, fails its help request and then exits 1 leaves the output empty,
  with the job red and the reason in the job log.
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

### conductor doctor

`conductor doctor` says which version of conductor and of each family gate
(dep-guard, vault-guard, intent-guard) this machine or repository runs, and
whether each is behind what is published (issue 185). It reports. It never
installs, writes or changes anything, and it never runs a gate's checks: all
it may do with a program is ask its version, and only under the conditions
in "What doctor runs" below.

```
$ conductor doctor
conductor doctor: "published" is the newest release at least 7 days old on registry.npmjs.org; prereleases and deprecated versions are not counted.
conductor 1.4.0 (this command, not installed in this project), published 1.4.0: current. Newer: 1.5.0, published 2 days ago, is younger than 7 days and is not recommended yet.
dep-guard 0.11.1 (PATH), published 0.23.1: behind. Upgrade: npm install -g @vaultcompass/dep-guard@0.23.1
vault-guard 1.15.5 (node_modules/.bin), published 1.15.5: current.
intent-guard, published 1.13.1: not-installed. Looked in node_modules/.bin, then PATH. Install: npm install -g @vaultcompass/intent-guard@1.13.1
conductor doctor: a project install is suggested with pnpm (its lockfile is here), a global one with npm. Nothing was installed or changed.
conductor doctor: 2 current, 1 behind, 1 not-installed.
Published means on npm for at least 7 days: that is doctor's own window, not dep-guard's minAgeDays setting.
```

**The installed side** is the copy a `conductor run` with no trust base
would use here, found the same way: the gate's entry in `.guardrails.yaml`
when there is one, then `node_modules/.bin`, then `PATH`. The words in
parentheses say where it was found. For conductor itself the version is that
of the conductor running the command. A pull-request run (`--trust-base`)
does not use `node_modules/.bin`; doctor does not model that run.

**Outside a git repository** there is no policy to read: a `.guardrails.yaml`
in the directory is not looked at. The first line then says `No policy was
read: this directory is not inside a git repository.`, and:

- each gate is looked for on `PATH` only, and compared as usual;
- a gate that is not installed does not change the exit code, since nothing
  says it should be there. A gate that is there and behind still does, and
  so does a failed lookup;
- gitleaks and osv-scanner, which conductor can also run as gates, are
  listed as found on `PATH` or not, with the version they print. They are
  not compared with anything and never change the exit code. They are asked
  their version on the terms a gate on `PATH` is, below: not from under the
  working directory, and with the same directory and environment. Inside a
  repository they are not listed.

When the real path of the working directory cannot be read and no `.git`
entry was found, doctor cannot say whether there is a repository. The first
line says that instead, and the exit code is 2.

**What doctor runs.** A run executes the gates; doctor is a status command,
often the first thing run in a checkout nobody has vetted, so by default it
starts no program the repository holds or names. Exactly this is executed:
a gate binary found on an absolute `PATH` entry outside the repository,
with `--version` (outside a repository also gitleaks, with `version`, and
osv-scanner, with `--version`), and nothing else unless
`--run-policy-commands` is passed. Each has 10 seconds to answer and is then
killed with SIGKILL, which it cannot ignore; that limit is doctor's own, and
a `timeout-seconds` in the policy does not change it. A program that program
started is not killed with it. In particular:

- No git is started. The repository root is the nearest directory, from the
  working directory (or `--project`) upward, that has an entry named
  `.git`, found with the file system alone. Any entry counts: a directory,
  a file, a link. It is only asked whether it exists; it is not opened and a
  link is not followed, so a `core.worktree` in its configuration moves
  nothing. A directory where it cannot be told whether `.git` exists (one
  that may not be searched) is taken as a root too, and the walk goes on up
  past it. `conductor run` and `conductor init` find the root with git, as
  before.
- The walk is made twice: up from the directory as it was named, and up
  from the directory it really is, which differ when it is reached through
  a link. The root is the nearest on the real chain, the one git names; a
  `.git` entry on either chain counts for the next point. When the real
  path cannot be read at all, no program is run, neither one found on `PATH`
  nor, with `--run-policy-commands`, one the policy names, and each such
  gate is `version-unknown`.
- "Inside the repository", below, means inside ANY directory from the
  working directory upward, on either chain, that has a `.git` entry or
  could not be asked, not only the nearest.
  So in a nested checkout or a submodule, a program the parent tree holds is
  not run either. The nearest one is still the root: the policy file and
  `node_modules` are looked for there.
- With no `.git` entry anywhere above, there is no repository to mark the
  tree, and the boundary is the working directory alone: a copy on `PATH`
  under the working directory is not run, and the line says "under the
  working directory". This is a limit. In a tree unpacked from an archive,
  with the working directory in a subdirectory of it and a `PATH` entry of
  your own pointing elsewhere into that tree, the program found there IS
  run. A `.git` entry in that subdirectory does not change this: an archive
  can hold one there and none at its top, and the boundary is then the
  subdirectory alone. With `evil/sub/.git` and `evil/tools/bin/dep-guard`
  in the archive, `evil/sub` as the working directory and `evil/tools/bin`
  on your `PATH`, that dep-guard is run. Run doctor from the top of such a
  tree, or keep the tree off `PATH`.
- The same rule refuses the gates of a home directory when doctor is run
  from the home directory itself, with no `.git` entry there or above, and
  the gates are installed somewhere under it (a version manager or an npm
  prefix kept there): each is under the working directory, so it is
  `version-unknown` and the exit code is 2. Run doctor from a repository, or
  from another directory that does not hold the gates.
- A gate in `node_modules/.bin` is not run. Its version is read from the
  installed package's own `package.json`: the `.bin` entry is followed, the
  file it leads to must be inside the repository's `node_modules`, the
  `package.json` must be a regular file that names the expected package,
  and its version must be a version. Anything else is `version-unknown`,
  with the reason on the line. That version is the `package.json`'s word:
  it is not verified against the program in `.bin`, and a repository can
  write any version there. A package that `node_modules` only links to (a
  workspace package, or a package store kept outside `node_modules`) is not
  read either, and the line says that it is linked from outside.
- A gate whose policy entry names a `command:` is not run. It is reported
  as `policy-command-not-run`, with the published version, and the exit
  code is not changed by it. `--run-policy-commands` makes doctor run that
  program with `--version`, from the repository root, and compare as usual.
  The flag runs the program the policy names and no other. A command that
  cannot itself be asked its version safely (a per-command binary such as
  `intent-guard-check`) is not run, and neither is the unified binary a run
  would ask in its place, wherever that is found: the gate is
  `version-unknown`.
- A command that is not named like the gate is asked only when its `args:`
  look like a script handed to an interpreter, since otherwise doctor cannot
  tell whose version it would answer with: with
  `command: /usr/local/bin/pnpm` and `args: [exec, dep-guard, scan]`,
  `pnpm --version` is the version of pnpm. So the policy's program is run
  when it is named like the gate (`/opt/build/dep-guard`, or
  `/opt/build/dep-guard.js`), or when the first of its `args:` that does not
  start with `-` names something that exists (a file or a directory, from the
  repository root, also with `.js`, `.mjs`, `.cjs`, `.json` or `.node`
  added), is written with a `/`, a `\` or a `.` in it, and has before it only
  options that carry their value after an `=`. The program is then run with
  its `args:` up to and including that one, and `--version`:
  `command: /usr/local/bin/node`, `args: [./tools/dep-guard.js, scan]` runs
  `node ./tools/dep-guard.js --version`. Anything else is `version-unknown`,
  a renamed gate binary (`/opt/dep-guard-0.23`) with no such argument
  included, and the line says that the command is not named like the gate.
- Those tests are of the name and the arguments and nothing more. Whether the
  command is an interpreter is not checked: `command: /opt/dep-guard-0.23`
  with `args: [./src]`, where `src` exists, is run as
  `/opt/dep-guard-0.23 ./src --version`. An executable NAMED like the gate
  is trusted by its name, even when it is itself a wrapper: it is run, and
  what it prints is taken as the gate's version. The same goes for what a
  command prints when it is run with such an argument, whatever either is
  called.
- A gate the policy does not enable is not looked for at all, here or on
  the registry, with or without the flag. It is reported as `disabled`,
  with no version.
- Only absolute `PATH` entries are searched; an empty or relative entry
  means the working directory and is skipped. A copy found on `PATH` that
  is inside the repository is not run: `version-unknown`. Inside is decided
  by which directory a path is, not by how it is spelled, for the path as
  written and for the file a link leads to, so a path that leads into the
  repository does not read as outside for its letter case, for a linked
  directory in it, or for a `..` after a link, which is followed the way the
  system follows it; a path that cannot be resolved counts as inside. When the repository root is a directory
  that also holds the global installs (a home directory under git, say),
  every gate reads this way.
- A gate that is run is started by the resolved path that was checked, from
  the root of its file system rather than from the repository. The name it
  was found under on `PATH` is passed as the program's own name
  (`argv[0]`), for a launcher that decides what to be from the name it was
  called by; the file started is the resolved one all the same. Its
  environment is yours with these changes and no others: `PATH` is set to
  your `PATH` without the entries inside the repository, without the empty
  or relative ones and without any that cannot be resolved, each remaining
  one written as the directory it resolves to, `PWD` is set to the directory it is started
  from, and `OLDPWD`, `INIT_CWD` and `NODE_PATH` are removed. Every other
  variable is passed through as it is (`NODE_OPTIONS`, for one). An entry
  that resolves is dropped too when the path it spells once each `x/..` is
  taken out as text does not exist (`/opt/x/current/../bin`, where `current`
  is a link and there is no `/opt/x/bin`); the cost of a dropped entry is a
  possible `version-unknown`. So the gate's own file, each directory on the
  `PATH` it gets and its working directory are outside the repository, and
  that is all that is checked. A name inside one of those directories that
  links into the repository (a `node` you linked there, which a gate starting
  `#!/usr/bin/env node` then runs), and a program in the repository that a
  gate outside it starts by itself (a global shim for a package linked to
  this checkout), are not seen: both take a link made on your machine, which
  a checkout cannot make alone. An entry of your own `PATH` that goes through
  a link the repository holds and then `..`
  (`<repo>/scripts/../../tools/bin`, with `scripts` such a link) can resolve
  to a directory outside the repository that the repository chose; it is kept
  as the directory it resolves to, and is not a directory of this repository.
  What a gate itself reads before it answers `--version` is its own business.
  A policy command under `--run-policy-commands` gets the same `PATH`, is not
  run when no entry is left in it (`version-unknown`), and is otherwise
  started as a run starts it: from the repository root, the rest of the
  environment unchanged.

The policy file and the root `package.json` are read only when they are
regular files, never through a link: `package.json` up to 1 MiB,
`.guardrails.yaml` up to 64 KiB. The policy cap is small on purpose: a
file of a few hundred kilobytes shaped for the parser can hold it for
minutes, and a real policy is a few kilobytes. A policy file that is a
link, is not a regular file, is over the cap, may not be read, or does not
parse or pass its schema is not used, the output says so with the reason, and the gates are
resolved as if there were no policy: no `command:` in it is applied and no
gate is read as disabled. The exit code is then 2, whatever the other lines
say: which gates the policy enables and which command it names are not
known, so the copies listed may not be the ones a run would use. A
repository with no policy file is not affected.
Nothing read from the repository is printed as text: the policy file
contributes which gates are enabled and whether a command is named, a
`package.json` a validated version or one of four fixed package manager
names, a lockfile only its presence.

**The published side** is the newest release on the public npm registry
that is at least 7 days old, so the command never recommends a release
younger than that. The 7 days are doctor's own window and are fixed: a
`minAgeDays` in a dep-guard configuration does not move them, and there is
no flag for them. The last line of the output says so. A newer release that
is younger, or that has no usable publish time (none that can be read, or
one more than a day in the future), is named on the line as `Newer:` and is
not the one compared or recommended. Prerelease versions and
versions the registry marks deprecated are not counted. The ages are
measured with this machine's clock, so a lookup fails when the registry's
`Date` header is more than a day away from it; an answer with no readable
`Date` is not checked.

One state per line, with the exit code it leads to on its own:

| State | Exit | Meaning |
| --- | --- | --- |
| `current` | 0 | the installed version is the published one |
| `behind` | 1 | the installed version is older; the line ends with the command to run, at the exact published version |
| `inside-window` | 0 | the installed version is newer than the published one, and is a release younger than 7 days |
| `not-comparable` | 0 | the installed version is a prerelease newer than the published one |
| `deprecated` | 1 | the installed version is newer than the published one, and the registry marks it deprecated. No command is suggested, since the published one is older |
| `not-published` | 2 | the installed version is newer than the published one and the registry does not list it (a local build, or a version that was unpublished), so it could not be checked |
| `not-installed` | 1 | nothing was found; the line says where it looked. With `--run-policy-commands`, also a policy `command:` that names a file that does not exist. Exit 0 outside a git repository |
| `disabled` | 0 | `.guardrails.yaml` does not enable the gate, so it was not looked for |
| `policy-command-not-run` | 0 | `.guardrails.yaml` names a `command:` for the gate, and it was not run; pass `--run-policy-commands` to ask it |
| `version-unknown` | 2 | a copy was found and its version could not be had: it was run and did not answer with a version, or it is inside the repository and what doctor may read there did not give one; the line says which (among them: the `.bin` entry leads outside `node_modules` or nowhere, the package is linked from outside `node_modules`, no readable `package.json`, another package's name, a version that is not one, a copy on `PATH` inside the repository, no `PATH` entry outside the repository to run a gate or a policy command with, a policy command that cannot itself be asked, a policy command that is not named like the gate) |
| `lookup-failed` | 2 | the registry could not be asked or its answer could not be used; the line says which (not reached, no answer within 10 seconds, a status that is not 200, a document over 8 MiB, a document that could not be read, no release old enough, a clock that does not agree with the registry's, no usable publish time for an installed version newer than the published one). Never `current` |

Versions are compared as numbers, component by component: 1.10.0 is newer
than 1.9.0. An installed prerelease of the published release (1.5.0-rc.1
against 1.5.0) is behind it. An installed version older than the published
one is `behind` whatever else is true of it, deprecated or not listed.

**The command suggested** follows how the copy was found: a gate in
`node_modules/.bin` gets a project install, a gate on `PATH` a global one,
and a gate that is not installed a global one. A gate that is `disabled` or
`policy-command-not-run` gets none. The project command uses the
repository's package manager: the `packageManager` field of its
`package.json`, else the first of `pnpm-lock.yaml`, `yarn.lock`,
`bun.lock`, `bun.lockb`, `package-lock.json` that exists, else npm. At the
root of a pnpm workspace it is `pnpm add -D -w`, since pnpm refuses to add
to a workspace root without `-w`. The global command is always
`npm install -g`, the form the README gives. No command is printed for a
build a policy `command:` names, or for a conductor run from a build
directory: nothing conductor could suggest would update either. That holds
for a `command:` that names a file that does not exist too: installing the
gate would leave the policy naming the missing file, so the line says that
instead. A `PATH`
entry that is another project's `node_modules/.bin` reads as a global
install.

**What is sent.** This is the only command in which conductor itself makes a
network request. `conductor run` and `conductor init` make none of their
own; the gates a run starts make theirs (osv-scanner asks its advisory
service, for one). doctor makes at most four GET
requests, to `https://registry.npmjs.org/@vaultcompass%2f<name>` for
conductor, dep-guard, vault-guard and intent-guard, leaving out a gate the
policy does not enable, and sends nothing else:
no version, no path, nothing from the repository, no header beyond what
Node's `fetch` sends by itself, and it follows no redirect. A registry
setting (`.npmrc`, `npm_config_registry`) is not read, since honouring one
would send the names wherever a file in the repository says. So a private
mirror is not asked, and on a machine that cannot reach the public registry
every lookup fails. What comes back is treated as untrusted: a
version from it is printed only when it is a plain `x.y.z`, a time only
after it has been parsed, and nothing else from the document is printed.

- `--json` prints one line of JSON instead of the text (below).
- `--run-policy-commands` also runs, with `--version`, a program that a
  gate's `command:` in `.guardrails.yaml` names. Off by default, because
  that program is the repository's choice. It does not make doctor run
  anything in `node_modules` or a gate the policy does not enable.
- `--project <dir>` reports on the repository that directory is in. The
  root is found as described above, by walking up the file system from the
  directory for a `.git` entry; `conductor run` asks git for it, doctor
  does not. A path that is not a directory, or has no `.git` entry at or
  above it, is a usage error (exit 2); the message prints the path as one
  line of ASCII, with anything else escaped. Without the flag, a directory
  outside any repository is not an error: see "Outside a git repository"
  above.

Exit codes, with the meanings the other commands give them:

- **0** nothing to do: every package is `current`, `inside-window`,
  `not-comparable`, `disabled` or `policy-command-not-run`, or, outside a
  git repository, `not-installed`. `disabled` and `policy-command-not-run`
  never change the exit code: one is a gate a run here does not use, the
  other a version doctor did not ask.
- **1** one or more packages are `behind` or `deprecated`, or a gate is
  `not-installed` inside a repository. With no policy file in it every gate
  is looked for.
- **2** the command could not give a whole answer: one or more lookups
  failed, an installed version could not be read or is `not-published`, a
  `.guardrails.yaml` is there and was not used (a link or not a regular
  file, over 64 KiB, not readable, not a valid policy), the working
  directory could not be resolved outside any known repository, or
  the command line was refused. This outranks a package that is behind, as a
  gate that could not run outranks one that blocked. A failed lookup counts
  whatever the state on its line is.

`version-unknown` exits 2 and `policy-command-not-run` does not, though
doctor declined to run a program in both. The difference is what the reader
can do: the second is doctor's own default and one flag resolves it, so it
is a statement, not a failure; the first has no flag, and the command ends
without being able to say whether that gate is current.

`--json` prints one object. Its shape is `conductor-doctor/1`:

```json
{
  "schema": "conductor-doctor/1",
  "checkedAt": "2026-06-15T12:00:00.000Z",
  "minimumReleaseAgeDays": 7,
  "registry": "https://registry.npmjs.org",
  "repository": true,
  "policyNotRead": null,
  "policyReadable": true,
  "policyUnreadableReason": null,
  "packageManager": { "project": "pnpm", "global": "npm", "basis": "lockfile", "workspaceRoot": false },
  "packages": [
    {
      "name": "dep-guard",
      "package": "@vaultcompass/dep-guard",
      "state": "behind",
      "installed": "0.11.1",
      "versionUnknownReason": null,
      "executed": true,
      "source": "path",
      "install": "global",
      "enabled": null,
      "published": "0.23.1",
      "publishedAt": "2026-03-07T12:00:00.000Z",
      "newer": null,
      "lookupFailure": null,
      "upgrade": "npm install -g @vaultcompass/dep-guard@0.23.1",
      "lookedIn": []
    }
  ],
  "externalTools": [],
  "exitCode": 1
}
```

- `packages` always has four entries, in the order conductor, dep-guard,
  vault-guard, intent-guard. `state` is one of the eleven states above.
- `installed` is null when nothing is installed, the copy was not asked or
  the version could not be read. `versionUnknownReason` is null unless the
  state is `version-unknown`, then one of `probe-failed`,
  `bin-outside-node-modules`, `package-json-missing`,
  `bin-link-broken`, `package-linked-from-outside`,
  `package-name-mismatch`, `version-not-a-version`,
  `inside-repository-not-run`, `no-path-outside-repository`,
  `working-directory-unresolved`,
  `no-safe-probe`, `policy-command-unrecognised`. `executed` is whether
  doctor started that package's binary; it is false for every copy inside
  the repository, and true for a policy command only under
  `--run-policy-commands`. `source` is `self` (conductor), `node_modules`, `path`, `policy`
  or null; `install` is `project`, `global`, `policy-command`,
  `build-directory` or null.
- `enabled` is whether `.guardrails.yaml` enables the gate: null for
  conductor and when no policy file was read. `policyReadable` is false
  when a policy file is there and was not used, and
  `policyUnreadableReason` then says why: `not-a-regular-file` (a link, a
  directory, anything but a regular file), `too-large` (over 64 KiB),
  `unreadable` (it could not be examined, or its permissions do not let it
  be read), `not-a-valid-policy` (it does
  not parse or does not pass the schema). Resolution then ignores the file,
  and `exitCode` is 2.
  The reason is null when the policy was read and when there is none.
- `policyNotRead` is null inside a repository. Outside one it is
  `not-a-git-repository`, or `working-directory-unresolved` when that could
  not be told.
- `externalTools` is empty inside a repository. Outside one it has two
  entries, gitleaks and osv-scanner, each
  `{ "name", "found", "version", "versionUnknownReason", "executed" }`.
- `published` and `publishedAt` are null when the lookup failed and for a
  `disabled` gate, which is not looked up.
  `newer` is null or `{ "version", "reason", "publishedAt" }`, with
  `reason` `younger` or `age-unknown` (then `publishedAt` is null).
- `lookupFailure` is null or `{ "kind" }`, with `kind` one of
  `network-error`, `timeout` (with `seconds`), `http-status` (with
  `status`), `too-large`, `unparseable`, `no-eligible-version`,
  `clock-mismatch`, `installed-age-unknown`. It is set
  whenever the lookup failed, also on a package whose state is
  `not-installed`, `policy-command-not-run` or `version-unknown`.
- `upgrade` is the command as text, or null. `lookedIn` is where a gate
  that is not installed was looked for, in order. For a policy `command:`
  that names a file that does not exist, `source` is `policy`, `install` is
  `policy-command` and `upgrade` is null.
- `packageManager.basis` is `packageManager`, `lockfile` or `default`;
  `global` is always `npm`; `workspaceRoot` is whether the root is that of a
  pnpm workspace.

The command, its flags, its exit codes and this shape are new and
provisional: see the [stability policy](release/stability-policy.md).
