# What the gates do not catch, and what failing closed costs

A clean conductor run means the five gates looked at what they look at and
found nothing they block on. It does not mean the change is safe. This page
says where each gate stops, so a green check is read for what it is, and
what you pay for a family that refuses to call a run clean when it could
not look.

Each gate's own documentation is the authority for its rules; this page
summarises them and links to them.

## The shape of the coverage

The family guards the edges of a repository, not the running program:

- **dep-guard** checks what comes in through package manifests and
  lockfiles.
- **vault-guard** checks what goes out: credentials in the files being
  committed (the hook), or anywhere in the tree (every other run).
- **intent-guard** checks which files a change touched against the task
  that was approved.
- **gitleaks** checks git history for secrets: every commit reachable from
  HEAD, or, on a pull request, the commits it adds.
- **osv-scanner** checks the dependency tree for known vulnerabilities.

None of them reads what your code does when it runs. A change that sends
user data to a new domain, adds an unauthenticated route, builds a SQL
query from input, or weakens an authorization check passes all five. Run a
code scanner (CodeQL, Semgrep) for that, and review the change.

Repository: [vaultcompasshq/conductor-assess](https://github.com/vaultcompasshq/conductor-assess).

## dep-guard: what comes in

Reads npm and Python manifests and lockfiles. Full detail:
[ecosystem coverage](https://github.com/vaultcompasshq/dep-guard/blob/main/docs/ecosystem-coverage.md)
and [lockfile support](https://github.com/vaultcompasshq/dep-guard/blob/main/docs/lockfile-support.md).

It does not catch:

- **Other ecosystems.** Go, Rust, Java, Ruby and the rest are not read.
  `go.mod` and `go.sum` are named as not read in the run's coverage block;
  others are not mentioned.
- **Code that arrives outside a package manager**: a `curl | bash` in a
  script, a Docker base image, a GitHub Action referenced by tag, vendored
  or copied source.
- **A malicious package with a correct name.** dep-guard judges names,
  sources and lockfile integrity. A real, correctly spelled package whose
  new version is malicious is not a dep-guard finding; with `online: true`
  the publish-age check holds back very new releases, and osv-scanner
  reports it once an advisory exists.
- **Python typos of projects the repository does not already use**, unless
  `online: true` is set and the typo is not a registered project. No list
  of popular PyPI projects ships.
- **Python lockfile tampering.** Python lockfiles are read for names; their
  hashes and sources are not judged.
- **Transitive git or url sources in yarn and bun repositories**, whose
  lockfiles are noted but not parsed.
- **An npm package built by `node-gyp`** when the lockfile leaves its
  `hasInstallScript` flag off. `npm ci --ignore-scripts` blocks that build.

## vault-guard: what goes out

Scans the files being committed, the working tree, or a CI checkout for
credentials. Full rule list:
[RULES.md](https://github.com/vaultcompasshq/vault-guard/blob/main/docs/RULES.md).

It does not catch:

- **Secrets in git history.** vault-guard is not a history scanner; that is
  gitleaks' job in this family, and it only runs where gitleaks is
  installed and the checkout has the history (`fetch-depth: 0`).
- **Credentials with no rule and too little entropy.** Provider keys are
  matched by pattern; generic `api_key` and `secret` assignments are gated
  on entropy, so a short or dictionary-word password in an unnamed field
  can pass.
- **Secrets that leave by another route**: pull request bodies and
  comments, CI logs, build artifacts, published package tarballs, container
  image layers.
- **Data that is not a credential**: personal or customer data in
  fixtures, seed files or test snapshots.
- **A secret split or encoded** so that no single line or block carries
  it whole.

## intent-guard: what the change was meant to be

Compares the paths a change touched with a frozen intent contract.

It does not catch:

- **What changed inside a file.** It reads which files were touched, not
  their contents. A harmful edit inside an allowed file passes.
- **Anything without a contract.** With no frozen contract the gate reports
  that nothing was checked and does not block, unless the policy says
  otherwise. A contract that puts too much in scope approves too much.
- **Advisory constraints.** A constraint taken from a prose rules file
  (`CLAUDE.md`, `AGENTS.md`, cursor rules) is reported and never blocks;
  only a user-stated or promoted constraint can.

## gitleaks and osv-scanner

conductor runs them from `PATH` and does not install them. If either is not
installed, conductor reports the gate as missing and the run as could-not-run
when that gate is enforced. osv-scanner finds only vulnerabilities that
already have a published advisory; a lockfile it is not handed is not
scanned, and the report says which tracked files were not handed to it,
each under its kind: manifests, lockfiles in a format it cannot read,
requirements files that failed the pin check, container files and workflow
files (`conductor/manifests-not-handed`, see
[rule ids](rule-ids.md#conductormanifests-not-handed)).

osv-scanner's report names the package, its version, the fixed version and
the lockfile. It does not say whether your own manifest names the package or
another dependency brings it in, and it gives no dependency path, so
conductor cannot say which upgrade clears a blocking advisory. The report
gives both routes instead (raise it in your manifest; or upgrade the package
that brings it in, or pin the fixed version with your package manager's
override field) and names the command that shows which applies.

## conductor itself

conductor scans nothing. It adds no finding about your code. It reports on
the gates: which ran, which could not, and what each said.

- **A gate it was not told to run is not run.** `enforce: false` gates run
  and report, and what they find never fails the check. (What conductor
  refuses before such a gate has judged anything still does, on a pull
  request: a shallow checkout for the history gate, a gate program the pull
  request chose, a gate that is not the pinned version.)
- **The pre-commit hook is per clone.** A teammate who never ran
  `conductor init --hook`, or whose `core.hooksPath` points elsewhere, has
  no local check; the CI check is the one that holds for everybody.
- **The hook checks what the policy file in that work tree says.** One hook
  serves every linked work tree, and a work tree whose own `.guardrails.yaml`
  runs no gate at commit commits unchecked, with a line saying so. `conductor
  init --hook` refuses to install over such a file; it cannot see one in
  another work tree, or an edit made after it ran.
- **On a pull request, the policy comes from the base branch.** A pull
  request cannot loosen the check it is judged by, which also means a new
  policy takes effect only after it is merged.

## What failing closed costs

The family's rule is that a run that could not look is not a clean run. That
rule has a price, and it is paid in blocked pull requests:

- **A gate that could not run fails the check (exit 2)** when it is enforced:
  a gate not installed, output that could not be read, a timeout, a
  gate older than this conductor supports. Nothing was checked, so nothing is
  called clean. The fix is usually installing or upgrading the gate, not
  changing the code.
- **vault-guard refuses to scan with a broken config file** rather than
  falling back to defaults that would hide the rules you meant.
- **dep-guard online checks exit 2 on a pull request** when a name cannot be
  checked: a registry that does not answer, or a name withheld because the
  repository defines it locally and the change itself is what makes it
  local. `onlineUnchecked: "note"` downgrades the first kind and not the
  second. A new npm dependency that shares its name with any tracked
  `package.json`, a test fixture included, exits 2 on a pull request, and
  there is no config escape for that.
- **intent-guard fails a missing or unapproved contract** when the policy
  requires one, because a gate with nothing to check against has not
  passed.
- **The Action refuses a pull request that pins a gate below the version
  the action tag ships.** Remove the pin or move it forward. Since v1.5.0
  it also refuses, on every event, any of the four version inputs below
  the floor of the tag (conductor 1.5.0, dep-guard 0.24.0, vault-guard
  1.16.0, intent-guard 1.14.0 at that tag), with the same two remedies.
- **The first pull request that adds `.guardrails.yaml`** has no base policy
  to read, so it is reported as a proposal rather than judged.

Each of these is reported with the reason and the fix. If one blocks you
and the reason does not say how to move forward, that is a bug: open an
issue.
