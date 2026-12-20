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
the day you upgrade the ref (see [The Action](../README.md#the-action)). Outside a pull request
an explicit pin is unaffected, which is how a stale pin can sit unnoticed
until the first pull request after the upgrade.

**Pin the action ref to a full commit SHA** with the tag as a comment, for
example `uses: vaultcompasshq/conductor@<40-character SHA> # v1.0.0`. To
find the SHA for a tag, run
`git ls-remote https://github.com/vaultcompasshq/conductor 'v1.0.0^{}'` or
read it off the Releases page. The tags are annotated, so ask for the
commit the tag points at (the `^{}` form) and not the tag object: a ref
lookup such as `gh api .../git/ref/tags/v1.0.0` returns the tag object's
SHA, which is not the commit to pin.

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
| Unreleased | package | not set yet | none stated yet. What to do: [Upgrading to the next release](#upgrading-to-the-next-release) |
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

## Upgrading to the next release

Not tagged yet. CHANGELOG.md, section Unreleased, has the detail.

- **Text you may parse.** A vulnerabilities gate that was handed lockfiles
  while part of the repository's dependencies was not handed to it ends
  its line with `; not covered: ` and the ecosystems, each with why, for
  example
  `gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking; not covered: Python (no lockfile), Gradle (no lockfile)`.
  This is the line in the text report's head block, the step summary and
  the pull request comment; the job log line ends with the same clause.
  The clause is last on the line, after `, not enforced`. The ecosystem
  names and the three reasons (`no lockfile`, `unreadable lockfile`,
  `requirements not pinned`) are closed sets. The one-line summary of a
  clean run can carry a new sentence, `Not covered by vulnerabilities
  (osv-scanner): ...`, and the gate's SARIF run a new property,
  `properties.notCovered`, a list of `{ ecosystem, reasons }`. A fully
  covered gate's line is unchanged. Rule ids, exit codes, blocking counts,
  the verdict token and the wording of `conductor/manifests-not-handed`
  and `conductor/requirements-not-scanned` are unchanged. If you match the
  gate line with a pattern anchored at its end, allow the clause.
- **An older Action with this conductor.** The Action's gates step and its
  pull request comment read the head block only while each line matches a
  shape they know, and stop at the first that does not. An Action of 1.2.3
  or earlier that installs this conductor (an explicit `conductor-version`
  above its default) does not know the clause, so on a partial run it
  stops at the vulnerabilities line: that row, the rows after it and the
  named findings are left out of the step summary and the comment lead.
  The verdict, the exit code and the full report in the comment are not
  affected. Move the action ref with the conductor version, which is what
  leaving `conductor-version` unset does.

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

## Upgrading intent-guard past its contract directory rename

intent-guard 1.3.0 moved its frozen contract from `.conductor/` to
`.intent-guard/`. Upgrade `@vaultcompass/conductor` alongside it, to 0.2.3
or later: 0.2.2 reads the old path, so with a newer intent-guard the intent
gate goes quiet instead of failing. Every release this page lists is well
past that; the warning matters only for a very old pin.
