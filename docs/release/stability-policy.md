# Stability policy

**Effective:** 1.0.0
**Package:** `@vaultcompass/conductor`, and the composite Action at the root of
this repository.

This file says what a version of conductor promises. It states only what is
already true and written down elsewhere in this repository: where a promise
is made by a document or a test, the line below names it. Back to the
[README](../../README.md).

## Two version numbers

The Action tag (`vaultcompasshq/conductor@<tag>`) and the npm package version
(`@vaultcompass/conductor`) are two numbers. A package release moves both. An
action-only release moves the tag and leaves the package where it is; the
CHANGELOG entry says so and names the `conductor-version` default that stays.
See [Upgrading](../upgrading.md) for the default of each input per tag.

Versions are `MAJOR.MINOR.PATCH`. 1.0.0 is the first 1.x release; before it
the 0.x line made no compatibility promise beyond what the CHANGELOG header
says, and this file does not reach back to it.

## What counts as the public surface

A change to any of these that breaks a script, workflow or consumer written
against the previous version is a major release:

- **CLI flags and exit codes.** The flags of `conductor run` and
  `conductor init`, as documented in [Commands](../commands.md). Exit 0 means
  every enabled gate ran and none blocked, 1 means at least one blocked, 2
  means a gate could not run or the invocation was refused.
- **Policy-file keys.** The keys of `.guardrails.yaml`, as documented in
  [The policy file](../policy-file.md) and declared in
  `schema/guardrails.schema.json` (`$id` `guardrails-1`, `version` the
  constant 1).
- **Action inputs and outputs.** The inputs declared in `action.yml` and the
  two outputs, `sarif` and `verdict`. The `verdict` output is one token from
  the closed set described under "The verdict token" in
  [Commands](../commands.md). The promise covers a token that was written.
  An empty `verdict` means no verdict was written, and which runs leave it
  empty is not part of the surface: a minor release may write a token on a
  run that left it empty before, and the CHANGELOG then says so as a change
  in behaviour. A token is never taken away from a run that had one.
- **The reusable workflow, once it has been verified.** The inputs
  (`install-external-gates` among them) and the `verdict` output of
  `.github/workflows/gates.yml`, and the id of its one job, `conductor`,
  which is the second half of the check name a caller's branch protection
  matches. This promise starts with the first release after the workflow
  has been verified on a hosted runner from a calling repository, and the
  CHANGELOG entry of that release will say so. It has now run there, on a
  pull request from a branch of the calling repository, with and without
  findings; no release has been made since, so until then, see below.
- **Rule ids.** Every id in `src/rule-ids.ts` is a SARIF rule or notification
  id, or a diagnostic code, and consumers match on it. A value there never
  changes; a new id is added, never renamed in place.
- **The report line shapes the Action reads.** The Action reads the head
  block of the text report by shape and by position: the version line, the
  `verdict-token:` line directly under it, the one line per gate, the
  `findings:` count line, and the `control-changes:` pointer line. Their
  shapes are the contract between the CLI and the Action; see
  [Commands](../commands.md).

`conductor doctor` is not yet part of that surface. Its flags, its exit
codes (0 nothing to do, 1 behind, deprecated or not installed, 2 a lookup
failed, an installed version could not be read or is not published, or a
policy file is there and could not be used), its
eleven state words and its
`--json` shape (`conductor-doctor/1`) are
provisional in the release that first ships it, and may change in a minor
release with a CHANGELOG entry. They join the list above in a later release,
and the CHANGELOG will say when. Its text lines are report prose.

## What may change in a minor or a patch

- **Verdicts.** A new release of a gate can newly block, or change, a run
  that passed. conductor does not freeze what a gate finds; each gate's own
  repository says what its releases promise.
- **New things.** A minor release may add flags, policy-file keys, Action
  inputs, rule ids and notifications.
- **The reusable workflow, until it has been verified.** Before the release
  named above, the inputs, the output and the job id of
  `.github/workflows/gates.yml` may change in a minor release. The CHANGELOG
  says when they do.
- **Wording.** Report prose that is not one of the shapes above.

## How the gate default versions move

The Action installs all four packages itself, each at an exact version, and
each input defaults to the version the tag ships. The three gate defaults
(`dep-guard-version`, `vault-guard-version`, `intent-guard-version`) are on
their own clock: they move when a gate ships something this umbrella needs,
not when the package releases. A move that is not a package release ships as
an action-only tag, and its CHANGELOG entry says what the newer gate changes
for an adopter who took the default, including anything it stops blocking. A
default never moves to a version below the floor in `TRUST_BASE_MIN_VERSION`
(`src/gate-runner.ts`). The recommended shape is to leave all four version
inputs unset and move only the Action ref, pinned by full commit SHA with the
tag as a comment.

## The 0.x pin refusal

On a pull-request run (where `GITHUB_BASE_REF` is set), the Action refuses a
version input naming a version below the one the tag ships, because the
workflow file on such a run is written by the pull request being judged and an
older pin would let it pick a weaker judge. Since 1.0.0 that includes every
`conductor-version` in 0.x. The fix is to remove the input. Pinning forward
is accepted. See [The Action](../../README.md#the-action).

## Support

Only the latest published minor receives security fixes; an earlier minor is
not patched. See [SECURITY.md](../../SECURITY.md).
