# Normalizer fixtures

Every file here is the literal stdout of a real gate binary, captured once
and committed unchanged. Nothing in this directory was written by hand,
because a hand-written fixture only proves the normalizer agrees with
whoever wrote the fixture. The gate version is in each file name, so a
fixture that stops matching a newer release is visible as a stale name
rather than as a silent disagreement.

The scratch repository behind every capture is one commit of a two-file
Node project, with a second commit staged but not committed:
`package.json` gains two dependency names that are not real packages
(`lodahs`, a near-miss for `lodash`, and `reqeusts-http-client`), and a new
`src/config.js` carries a fabricated GitHub token that matches no real
account. The clean captures come from a sibling repository with an
ordinary new source file staged and nothing else.

Paths below are written relative to each product's own checkout.

## dep-guard 0.2.0

    dep-guard scan --staged --format json --corpus-dir <corpus>

`dep-guard-0.2.0-blocking.json` is the staged squat plus the unknown name;
`dep-guard-0.2.0-clean.json` is the same command in the clean repository.
`--corpus-dir` points at a locally built corpus, which is why the
`corpusBuiltAt` timestamp in the fixture is a date rather than a release.

## vault-guard 1.4.2

    vault-guard scan --staged -f json

`vault-guard-1.4.2-blocking.json` is the staged token;
`vault-guard-1.4.2-clean.json` is the clean repository.

## intent-guard 1.2.0

    intent-guard-check --project . --staged --json

Run after `intent-guard init`, `intent-guard extract`, and
`intent-guard freeze`, with a `budget` block hand-added to the frozen
contract so the change-budget rules have something to fire on.

`intent-guard-1.2.0-budget-blocking.json` has three budget violations and
no drift findings. `intent-guard-1.2.0-drift.json` is the same command with
`--signals` and `--message` added so the drift half is non-empty too; it is
the fixture that covers `finding_details`, which 1.2.0 added and which
earlier design notes assumed would not exist.

## intent-guard 1.2.1

The four captures behind the pull-request flow, taken from
`@vaultcompass/intent-guard@1.2.1` installed from the registry into a
throwaway package, run against a throwaway project holding
`superpowers/specs/2026-09-03-widget-cache-design.md` and
`superpowers/plans/2026-09-03-widget-cache.md` from this directory as its
`docs/superpowers` tree. Every command below ran with the project directory
as the working directory and `--project .`, which is why no absolute path
appears in any of them: with an absolute `--project`, 1.2.1 echoes absolute
paths back in `spec_dir` and `imported_files`.

    intent-guard import-spec --project . --from superpowers --dry-run
    intent-guard freeze --project . --approved-by "conductor: ..." --yes --json
    intent-guard check --project . --paths <changed> --json

`intent-guard-1.2.1-import-spec-superpowers-dry-run.json` is the drafted
contract the umbrella freezes for one run. `contract_id` and `frozen_at` are
minted per invocation, so this capture's id differs from the one in the
freeze capture beside it; nothing reads either.

`intent-guard-1.2.1-freeze.json` is the approval step.
`intent-guard-1.2.1-check-budget-blocking.json` is three changed paths
against the spec's `allowed_paths: ["src/widget/**"]` and `max_files: 2`,
which breaches both rules. `intent-guard-1.2.1-check-passing.json` is one
path inside the budget. `intent-guard-1.2.1-check-no-contract.json` is the
same command in a project with no state directory at all.

These are captures of **1.2.1**, so the `.conductor` paths inside them are
that version's output and must stay exactly as they are. intent-guard 1.3.0
renamed the state directory to `.intent-guard`, and the umbrella reads both;
rewriting these files to the new name would turn a record of what 1.2.1
really printed into a guess about what 1.3.0 prints, which is the whole
failure this directory exists to prevent. A 1.3.0 capture is worth adding
beside them rather than instead of them.

### Why the spec here is not one of the real org specs

The captured chain was also run against a real spec and plan pair from a
sibling repository, and the drafted contract that came back carries two
things this repository's own lint refuses in a tracked file: absolute
machine paths, lifted verbatim out of the plan's `Run:` lines, and em
dashes out of the spec's prose. That is a true property of the tool on real
input rather than a problem with the capture, and it is the reason
intent-guard's own docs tell you to scrub a draft before freezing it. The
committed fixtures therefore come from a spec and plan written for the
purpose, in the same shape and with a budget block; the real-artifact run
is recorded in the branch's report instead of here.

## intent-guard 1.7.0

Built from the sibling `intent-guard` checkout at `main` (`pnpm build`), run
against a throwaway one-commit repository with a hand-written frozen
contract at `.intent-guard/intent-contract.yaml` whose `budget` block
carries two entries no git path can match: `/etc/widget.conf` in
`protected_paths` (a leading slash) and `src/widget//export.ts` in
`allowed_paths` (an empty path segment). Neither entry was written through
`intent-guard extract` or `import-spec`, which would refuse them; this is
the hand-edited-after-freeze shape the validator exists to catch.

    node packages/skill/dist/check-cli.js --project <fixture repo> --json

`intent-guard-1.7.0-check-warnings.json` is that run (exit 0, no changed
paths given so neither `drift` nor `budget` appears). Both invalid entries
come back as `warnings` strings, intent-guard 1.7.0's new advance notice
that these two rules will block starting in 2.0.0.

## intent-guard 1.10.4

`intent-guard-1.10.4-check-no-contract-skipped.json` was written by hand from
the source at that tag, before 1.10.4 was on npm (`checkGate` in
packages/core/src/gate.ts, the no-contract return with require-frozen off, and
the JSON branch of packages/skill/src/check-cli.ts), and the published 1.10.4
has since printed the same bytes for
`check --project . --no-require-frozen --json` in a project with no contract.
Status stays `ok` and exit 0; the new `skipReason` string is the only thing
that says nothing was checked.

## gitleaks 8.30.1

Release `v8.30.1`, the `darwin_arm64` tarball from the gitleaks GitHub
release, checked against `gitleaks_8.30.1_checksums.txt` with
`shasum -a 256` before use. The version probe is a subcommand, not a flag:

    $ gitleaks version
    8.30.1

It prints that one line and exits 0 without scanning, so the candidate is
marked version-safe.

The blocking capture comes from a throwaway two-commit repository. The
first commit adds `config.json` carrying a synthetic Doppler-shaped token
(`dp.pt.` and 43 alphanumerics) which belongs to no account. Only its first
twelve characters, `dp.pt.q7ZkR2`, are written here, so this file does not
itself carry a token shape for push protection or a secrets gate to stop
on; the normalizer tests assert that prefix never reaches a finding. The
second commit deletes the file, so the secret exists only in
history. Both commits use the throwaway identity `Fixture
<fixture@example.invalid>`, which is why that name appears in the report.
The command was the argv the umbrella built on a local run at the time:

    gitleaks git --report-format json --report-path <out> --exit-code 3 \
      --redact --no-banner --log-opts HEAD <repo>

The umbrella now also passes `--log-level info` and puts
`--diff-merges=first-parent` in front of the `--log-opts` scope. The
fixture was not re-captured: the same repository scanned with
`--log-level info --log-opts "--diff-merges=first-parent HEAD"` wrote a
report byte-identical to it (exit 3). gitleaks splits the `--log-opts`
value on spaces, so the two git options arrive separately.

`gitleaks-8.30.1-history-blocking.json` is the report file (exit 3). It
has one entry, rule `doppler-api-token`, with `Match` and `Secret` both
`REDACTED`. The field names match the gitleaks README: `RuleID`,
`Description`, `StartLine`, `EndLine`, `StartColumn`, `EndColumn`,
`Match`, `Secret`, `File`, `SymlinkFile`, `Commit`, `Entropy`, `Author`,
`Email`, `Date`, `Message`, `Tags`, `Fingerprint`. `Fingerprint` is
`commit:file:rule:line`. `gitleaks-8.30.1-history-clean.json` is the same
command against a one-commit repository holding only a README (exit 0,
report `[]`).

Two error observations the runner depends on:

- A missing `--config` file is a fatal log line (`FTL`), exit 1, and no
  report file is written.
- A git failure is NOT an error exit. With `--log-opts origin/main..HEAD`
  in a repository that has no `origin/main` (the shape of a shallow
  pull-request checkout that never fetched its base), and equally with the
  scan path pointing at a directory that is not a repository at all,
  gitleaks logs the git error at `ERR` level, scans 0 commits, writes a
  report of `[]`, and exits **0**. `gitleaks-8.30.1-unknown-base-ref.stderr.txt`
  is that run's stderr, byte for byte, ANSI colour codes included: gitleaks
  colours its log even when stderr is not a terminal. Read by exit code
  alone this is a clean pass over nothing, so the runner also reads
  stderr for an `ERR` line.

One suppression observation, from a throwaway pull-request branch that
added the token and then a `.gitleaksignore` naming its fingerprint:
gitleaks loads `<scan root>/.gitleaksignore` even when
`--gitleaks-ignore-path` points somewhere else, so the flag alone does not
stop a head-side ignore file. With the scan root given as the repository's
git directory (`git rev-parse --absolute-git-dir`) instead of `.`, the same
history is scanned, `File` values are still repository-relative, the head's
ignore file is not loaded, and an ignore file passed through the flag still
applies. That is what the umbrella does on a pull request.

## osv-scanner 2.6.0

Release `v2.6.0`, the `osv-scanner_darwin_arm64` binary from the
osv-scanner GitHub release, checked against `osv-scanner_SHA256SUMS` with
`shasum -a 256` before use. The version probe prints four lines; only the
first is read:

    $ osv-scanner --version
    osv-scanner version: 2.6.0
    osv-scalibr version: 0.5.2
    commit: e840a6e8adb14b7777c78e26cfbf6e2abc1d1fc6
    built at: 2026-09-14T01:44:58Z

It exits 0 without scanning, so the candidate is marked version-safe.

    osv-scanner scan source --format json --recursive <dir>

osv-scanner writes `results[].source.path` as an ABSOLUTE path whatever
scan root it is given, `.` included, so a run in CI names the runner's
checkout directory. The umbrella makes it repository-relative before it
reaches a report. For these captures `<dir>` was a symbolic link at
`/tmp/conductor-osv-fixture` (and `-clean`, `-empty`) pointing at the
scratch directory, because osv-scanner keeps the path it was given rather
than resolving the link, and a scratch directory's own path is a
machine-specific one this repository's lint refuses.

The umbrella no longer walks a directory: it hands each tracked lockfile
over by name, `osv-scanner scan source --format json --lockfile <file>`.
The fixtures were not re-captured, because the output does not differ:
`--lockfile /tmp/conductor-osv-fixture/package-lock.json` against the same
lockfile produced a file byte-identical to
`osv-scanner-2.6.0-blocking.json` (exit 1). `source.path` is still
absolute with `--lockfile`, a relative lockfile path included, so the
umbrella still makes it repository-relative.

Why not the walk, observed on a throwaway repository: with
`package-lock.json` tracked but also listed in `.gitignore`, `--recursive`
over the repository exits **128**, no package sources found, while
`--lockfile package-lock.json` scans it. The walk honours `.gitignore` for
tracked files too.

gitleaks inline allows, observed on the same throwaway pull-request branch:
a second token followed by `# gitleaks:allow` on the same line is not
reported by a plain run, and is reported (`deploy.env:1:15`) once
`--ignore-gitleaks-allow` is passed, which the umbrella does on a pull
request.

`osv-scanner-2.6.0-blocking.json` is a `package-lock.json` resolving
`lodash@4.17.20` (exit 1): five advisories in three `groups[]` entries,
each group carrying `max_severity` as a CVSS base score string (`5.3`,
`8.1`, `6.9`) and listing every advisory id it merges, and every advisory
naming a `fixed` event (`4.17.21`, `4.17.23` or `4.18.0`).

The first blocking capture was `nanoid@5.0.9`, the package the proof
repository hit. It is not committed: one of its advisories carries an em
dash in its upstream `details` text, which this repository's lint refuses
in a tracked file, and a fixture is never edited by hand. That capture did
show one shape the lodash one does not, and the normalizer handles it: an
advisory with several `affected[]` ranges for the same package (nanoid's
GHSA-28wg-ghj8-5hjv fixes at `3.3.16` for the `0` range and at `5.1.16`
for the `4.0.0` range), so the fixed version has to come from the range the
installed version falls in rather than from the first `fixed` event.

`osv-scanner-2.6.0-clean.json` is a lockfile resolving only
`is-number@7.0.0` (exit 0, `results: []`).

Two exit observations the runner depends on:

- An empty directory prints nothing on stdout, `No package sources found,
  --help for usage information.` on stderr, and exits **128**.
- A `--config` path that does not exist prints `Failed to read config
  file` on stderr and exits **127**.

## osv-scanner 2.4.0

Taken for the osv design (docs/superpowers/specs, 2026-10-11): ecosystem
coverage and the base comparison. The binary is the Homebrew build; its
probe prints no commit:

    $ osv-scanner --version
    osv-scanner version: 2.4.0
    osv-scalibr version: 0.4.5
    commit: n/a
    built at: n/a

The notes above were taken against 2.6.0; everything in this section was
taken against 2.4.0. Paths in the two captures were replaced with
`/tmp/conductor-osv-fixture` for the reason given above.

`osv-scanner-2.4.0-license-violation.json`:

    osv-scanner scan source --format json --no-resolve --licenses=Apache-2.0 \
      --lockfile <dir>/requirements.txt

over a `requirements.txt` holding only `click==8.1.7`. Exit **1** with no
`vulnerabilities` anywhere: the package carries `licenses` and a
non-empty `license_violations` beside `package`, and the top level carries
`license_summary` and `experimental_config`. A normalizer that reads only
`vulnerabilities` sees a clean scan of a run that exited 1.

`osv-scanner-2.4.0-deprecated.json`:

    osv-scanner scan source --format json --experimental-flag-deprecated-packages \
      --lockfile <dir>/package-lock.json

over a `package-lock.json` resolving only `querystring@0.2.1`, which npm
marks deprecated. Exit **1**, again with no vulnerability. The flag is NOT a
package-level key beside `vulnerabilities`: it is `"deprecated": true`
INSIDE the `package` object. The same run over `request@2.88.2` (also
deprecated, also carrying GHSA-p8p7-x288-28g6) printed the same field on
that package beside its advisory.

Observed through the real-binary tests in
tests/external-gates.real.e2e.test.ts ("osv-scanner, for real"):

- `go.mod` handed bare with `--lockfile`, requiring `golang.org/x/text
  v0.3.0`, exits 1 with advisories on that module. `go.sum` is never handed
  over (2.4.0 exits 127 on it: "could not determine extractor").
- `requirements.txt:requirements-dev.txt` (the parse-as form) with
  `jinja2==2.4.1` and `--no-resolve` exits 1 with advisories reported under
  `requirements-dev.txt`; an unpinned `requirements.txt` beside it is not
  handed over and is named in a diagnostic.
- A base `package-lock.json` resolving `lodash@4.17.20` and a pull request
  adding `minimist@1.2.0`: the base run over the copy reports the same
  lodash advisory ids, so every lodash finding is present-on-base and every
  minimist finding introduced.

## intent-guard 1.7.0 (advisory-capped constraint findings, issue #34)

    intent-guard check --project . --paths src/billing/export.ts \
      --signals "touched billing export path" --json

Run against a throwaway project with a frozen, approved contract:
`out_of_scope: ["billing export"]`, one critical constraint sourced from
`CLAUDE.md` ("Never touch the billing export path"), and the one changed
path above. This is the exact reproduction from issue #34.

`intent-guard-1.7.0-check-advisory-capped.json` is that run (exit 1,
`drift.action: soft_block`, score 71). It carries two drift findings: a
`scope_creep` finding at `strength: "strong"` that alone accounts for the
whole score and is genuinely what blocked the commit, and a
`constraint_violation` finding, also `strength: "strong"`, whose message
carries the literal `advisory ` prefix intent-guard 1.6.0 puts on a
constraint capped because its source is a prose rules file. Both findings
report the same `strength` and neither carries a `source` or `advisory`
field: the message prefix is the only signal that the second one never
raised `constraint_violation`, `criticalViolated`, or the exit code, which
is the gap issue #34 is about. The normalizer treats a `constraint_violation`
finding whose message starts with `advisory ` as never blocking, regardless
of the run's own `drift.action`.

`intent-guard-1.7.0-check-uncapped-constraint-blocking.json` is the same
command against the same throwaway project with one line of the contract
changed: the constraint's `source` is `user-stated` rather than `CLAUDE.md`.
Same changed path, same signal, same match. The `constraint_violation`
finding now carries no `advisory ` prefix ("critical constraint at risk: ..."
rather than "advisory critical constraint at risk: ..."), and its category
score of 90 shows it counting toward the drift score this time, unlike the
capped run where `categories.constraint_violation` stayed 0. This is the
fixture for the case the capped-finding fix must not touch: an uncapped
constraint_violation finding in a run that blocks stays blocking.

## Stated-reason captures (vault-guard 1.10.0, gitleaks 8.30.1, osv-scanner 2.4.0 and 2.6.0)

`stated-reason-captures.json` holds raw stderr, ANSI colour codes kept and
written as JSON escapes so the file stays ASCII, for the rule that picks the
"gate said" line of a gate that could not run. Captured on 2026-10-17 unless
an entry says otherwise, each from the real binary; none is constructed.
The only edit is the scratch repository's absolute path in one vault-guard
error line, replaced with `<repo>`.

- vault-guard 1.10.0, installed into a scratch prefix (never globally),
  `vault-guard scan -f json` with `FORCE_COLOR=1`, in a repository holding
  one file at mode 000: exit 2, the INCOMPLETE block. Line 1 is a colour
  code, a cross-mark emoji and `INCOMPLETE:`; line 2 holds colour codes and
  nothing else; then the file path indented two spaces, the error and the
  exclude hint indented four, another colour-only line, and a closing
  paragraph whose lines start with a colour code and only then with three
  spaces.
- The same repository plus one low-severity finding (a Google OAuth client
  id) and no `fail_on`: exit 2, and vault-guard's 1.4.0 upgrade note
  (`note:` and two indented continuation lines, each continuation starting
  with a colour code) is printed BEFORE the INCOMPLETE block. The note
  fires only when findings exist, none blocks and no threshold was set.
- gitleaks 8.30.1 with its own `--timeout 1` and conductor's flags
  (`--exit-code 3 --log-level info`, `--log-opts` with
  `--diff-merges=first-parent HEAD`) over forty commits of about 2 MB each:
  exit 1 (not 3), "INF 10 commits scanned.", then "ERR failed to scan Git
  repository error=context deadline exceeded", then three WRN lines, the
  last "no leaks found in partial scan".
- gitleaks 8.30.1 with conductor's flags over a repository with
  `diff.renameLimit` set to 1 and six files renamed with a change (an exact
  rename is found without the exhaustive pass, so the content has to
  change): exit 0, and the first two stderr lines are the WRN "exhaustive
  rename detection was skipped due to too many files." and "you may want to
  set your diff.renameLimit variable to at least 6 and retry the command."
- osv-scanner 2.4.0, `scan source --format json` with conductor's own
  `--lockfile` arguments for a truncated, invalid package-lock.json beside a
  valid requirements.txt, and `--no-resolve` (captured 2026-10-18): exit 127,
  the walk banner, a "Scanned ... found 1 package" line, an "End status:"
  line, then "Error during extraction: ..." and "extraction failed on
  specified lockfile". The scratch directory's path is replaced with
  `<repo>`.
- osv-scanner 2.6.0, `scan source --format json` with one `--lockfile`
  argument per file and HTTPS_PROXY and HTTP_PROXY set to
  `http://127.0.0.1:9`, where nothing listens, so api.osv.dev could not be
  reached (captured 2026-12-23, twice: over one pnpm-lock.yaml, and over a
  pnpm-lock.yaml and a uv.lock beside an `osv-scanner.toml` with one ignored
  advisory). Both exit 127 after four attempts with valid JSON and no results
  on stdout. The error line names the request and "connection refused"; in
  the second, "Loaded filter from: ..." comes before it and the unused
  ignores after it. The scratch directory's path is replaced with `<repo>`.

## Phase 3 readability captures (osv-scanner 2.4.0, gitleaks 8.30.1)

- `osv-scanner-2.4.0-two-lockfiles.json`: `osv-scanner scan source --format
  json` with two `--lockfile` arguments, two synthetic package-lock.json
  files, both pinning lodash 4.17.20 and the first also minimist 1.2.5 as a
  dev dependency. Trimmed to two advisories (GHSA-35jh-r3h4-6jhm and
  GHSA-xvch-5gv4-984h) and to the fields the normalizer reads; source paths
  rewritten under `/tmp/conductor-osv-fixture`. What it showed: ONE RESULT
  PER LOCKFILE, so `results.length` equals the lockfiles with findings, and a
  package-level `dependency_groups: ["dev"]` on the dev dependency.
- `osv-scanner-2.4.0-filtered.stderr.txt`: stderr of the same run with
  `--config` naming an osv-scanner.toml that ignores two advisories, one
  with `ignoreUntil`. The JSON carried no trace of either; stderr printed one
  "filtered out because: <reason>" line per advisory per lockfile and
  "Filtered 4 vulnerabilities from output". No expiry is printed anywhere.
- `gitleaks-8.30.1-merge-doubled.json`: `gitleaks git --redact` with
  `--log-opts "--diff-merges=first-parent HEAD"` over a synthetic repository
  where a branch appended a token at line 3 while main added two lines at
  the top, then a `--no-ff` merge. Two records: the branch commit at line 3
  and the merge at line 5. They differ in StartLine, Commit, Date, Message
  and Fingerprint and agree on RuleID, File, StartColumn, EndColumn and
  Entropy. Author and Email removed.
- `gitleaks-8.30.1-private-key-endcolumn-zero.json`: one entry from
  `gitleaks git --redact` with conductor's flags over the public
  elixir-plug/plug repository at 05bde70, captured for the 2026-10-18 audit.
  gitleaks reports its private-key rule on a PEM file with `"EndColumn": 0`
  (and StartLine equal to EndLine), which SARIF 2.1.0 forbids: the schema
  gives region.endColumn a minimum of 1. Author and Email replaced with the
  fixture placeholders; every other field is as captured.

## Intent spec selection baseline (2026-10-17)

`intent-spec-selection-baseline.json` is not a gate capture. It is the
section 8.1 measurement of the intent spec auto-selection design: the
0.10.0 substring rule and the 0.11.0 token rule run side by side over each
public guard repository's `docs/superpowers/specs` listing at the commit
named, paired with the head branch names of that repository's merged pull
requests (`gh pr list --state merged --limit 1000 --json headRefName`).
The per-repository counts and the pair table are the tool's output, not
hand-written; names that tripped the public-hygiene check were dropped and
only their count is kept. tests/intent-spec.test.ts replays the pairs, so a
later change to the rule shows its diff against real names.

## The Action's head-block readers as v1.1.0 shipped them

`action-v1.1.0/gates-step.sh` is the `run` script of the step with id
`gates` in `action.yml` at the `v1.1.0` tag, taken out of the YAML
unchanged, and `action-v1.1.0/pr-comment.mjs` is
`scripts/lib/pr-comment.mjs` at the same tag, unchanged. Not a gate's
output: conductor's own released code, kept because a workflow can pin the
Action at 1.1.0 while installing a newer conductor, and only the released
bytes show what that Action does with a newer report.
tests/nothing-scanned.test.ts feeds real reports through both.

## The Action's head-block readers as v1.2.3 shipped them

`action-v1.2.3/gates-step.sh` and `action-v1.2.3/pr-comment.mjs` are the
same two readers at the `v1.2.3` tag, taken out the same way and
unchanged. tests/partial-coverage.test.ts feeds the report of a partial
vulnerabilities run through both and checks that every gate row, finding
and next-step line survives the not-covered line under the count line.
