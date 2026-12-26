# Agent notes

`@vaultcompass/conductor` is the umbrella over three independently
installable guardrail gates (dep-guard, vault-guard, intent-guard): one
policy file, one init, one hook, and one report across all three. See
README.md for the Action and docs/ for the policy file and the hook.

## The one rule that matters here

This repository is a convenience layer, not a fourth gate. It scans nothing
and has no rules about anybody's code: the only findings it raises are about
the gates themselves: `conductor/gate-missing`,
`conductor/gate-output-unparseable` and `conductor/gate-failed`, which count
toward the exit code, and diagnostics that never do:
`conductor/blocking-count-mismatch` and
`conductor/blocking-threshold-unknown`, plus the `conductor/` notes on what the
vulnerabilities gate was handed and how it was run, such as
`conductor/lockfiles-empty`, and the `conductor/nothing-scanned` note on a
dep-guard or vault-guard run that examined nothing. It never writes into a
gate's own config.

Pull-request mode does not change that. On a run with `--trust-base` the
umbrella reads its OWN policy file from the base ref and passes the same ref
down to each gate that understands the flag; what a gate then does with its
own control files is that gate's decision, and the umbrella only reports
what each one said was proposed. If this repository disappeared, all three gates
would still install, configure, and run exactly as they do today, each on
its own. Keep every change consistent with that: nothing here should make a
gate depend on the umbrella to function.

The rule is about `conductor run` and the gates. Assessing a repository as
a whole (grading it against a rubric, reading facts about its reviews and
checks) is separate work under the Conductor name. It reads the gates'
reports and the repository, it never changes what `conductor run` reports
or exits with, and no gate depends on it. This repository ships no command
for it.

## Running the gates locally

    pnpm install
    pnpm build
    pnpm typecheck
    pnpm lint
    pnpm test

`pnpm lint` runs `scripts/check-public-hygiene.mjs`, the public-repository
hygiene guard (see below), and `scripts/check-invariant-citations.mjs`,
which fails when a citation in `docs/INVARIANTS.md` into `src/`, `tests/`,
`scripts/` or `action.yml` names a symbol (`src/run.ts#runAll`) or key path
(`action.yml#runs.steps.gates`) that file does not declare, cites a test
title that file does not contain, cites a line, or uses a citation form it
cannot read. It checks that cited symbols and titles exist, not that the
cited code or test is what the claim beside it is about. `pnpm test` builds first, since some tests spawn the
compiled `dist/` output.

## Hygiene rules for tracked files

`pnpm lint` fails a tracked file that contains any of the following:

- an em dash or an en dash. Prose and commit messages here are plain ASCII.
- a machine-specific absolute path: a home directory (`/Users`, `/home`) or
  a temporary directory (`/var/folders`, `/private`) with two or more path
  segments under it.
- a token, or two or three neighbouring words joined with nothing, whose
  SHA-256 hash matches the blocklist in `scripts/check-public-hygiene.mjs`.
  The blocklist holds hashes only; the internal product names it stands for
  are never written down in this repository.

It exits 2 when a tracked file cannot be read. `pnpm lint:commits` holds the
messages, authors and committers of this branch's commits to the same rules,
and `node scripts/check-public-hygiene.mjs --text <file>` a pull request
title or description. Neither is part of `pnpm lint`; run them before you
push and before you open a pull request.

`pnpm lint` also fails when `docs/INVARIANTS.md` cites a symbol or key path
that a file under `src/`, `tests/`, `scripts/` or `action.yml` does not
declare, cites a test title that file does not contain, cites a line in
one of them, or uses a citation form the check cannot read
(`scripts/check-invariant-citations.mjs`).

See CONTRIBUTING.md, public repository hygiene section, for the full detail
and for how to add a blocklist entry.

## Branch and pull request discipline

Never commit directly to `main`. Feature branches and pull requests only.
Never use `--no-verify`; a pre-commit hook failure is a finding, not an
obstacle.

## License

MIT, see [LICENSE](./LICENSE)
