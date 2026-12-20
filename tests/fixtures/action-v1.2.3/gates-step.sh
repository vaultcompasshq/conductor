set -eu
# Inherited by conductor and every gate it spawns. A gate reads its own
# control files from the trust base with its own git calls, and those
# must see that commit's own objects, as the CLI's own calls do.
export GIT_NO_REPLACE_OBJECTS=1

# The path the caller uploads, resolved from the WORKSPACE rather than
# from working-directory, which is where this step runs but not where
# the upload step does. Published BEFORE the gates run: the log is
# most worth having on the run that failed, and the caller's upload
# step is the one carrying if: always().
if [ "$WORKDIR" = "." ] || [ -z "$WORKDIR" ]; then
  SARIF_PATH="$OUTPUT"
else
  SARIF_PATH="${WORKDIR%/}/$OUTPUT"
fi
printf 'sarif=%s\n' "$SARIF_PATH" >> "$GITHUB_OUTPUT"

# An ARRAY, not a string. A string built by appending and expanded
# bare is word-split and then glob-expanded by the shell, so an
# output or spec containing a space becomes two arguments and one
# containing a bracket or a star is matched against the workspace,
# handing the gate whatever happens to be checked out.
ARGS=(run --stage "$STAGE" --format sarif --output "$OUTPUT")
# 1 once --trust-base is added to ARGS below, on either branch. The
# step summary reads it: a run handed a trust base whose report
# names no control-change lines says so rather than show nothing.
trust_base_passed=0

# ONE RUN, TWO OUTPUTS (issue #85). The same run that writes the SARIF
# log and sets this step's exit code also writes the text report, with
# --text-report, into the runner temp. The verdict token below is read
# from THAT file, and the pull request comment step posts THAT file, so
# the token, the comment and the job's exit code are all one run's
# answer. Before this the comment came from a second run of the gates,
# which could disagree with the first whenever a gate's answer was time
# or network dependent.
#
# ONLY WHEN THE INSTALLED CONDUCTOR HAS THE FLAG, decided by asking the
# installed binary rather than by comparing version numbers. The
# conductor-version input installs whatever it says, and a version older
# than the one that added --text-report exits 2 on an unknown option:
# passing it blindly would turn every run pinned there into
# could-not-run. The backward-pin rule in the validate step does NOT
# cover this. It only guards pull_request events, and it compares
# against the TAG_CONDUCTOR constants, which move with a release; a
# push run may pin any older version, and a tag whose constants have
# not been raised past the flag's version would let one through on a
# pull request too. Asking the binary is right for both. An older
# conductor takes the fallback below: no --text-report, no token, and
# the comment step renders its report the way it always did, with a
# second run.
#
# The help request has to SUCCEED as well as mention the flag: one that
# exits non-zero means "cannot tell", and cannot tell takes the
# fallback, which is the behaviour this action had before the flag
# existed.
text_report_supported=0
preview_supported=0
adoption_proposal_supported=0
if conductor_help="$(env -u ACTIONS_ID_TOKEN_REQUEST_URL -u ACTIONS_ID_TOKEN_REQUEST_TOKEN "$CONDUCTOR_BIN" run --help 2>/dev/null)"; then
  case "$conductor_help" in
    *--text-report*) text_report_supported=1 ;;
  esac
  case "$conductor_help" in
    *--preview*) preview_supported=1 ;;
  esac
  case "$conductor_help" in
    *--adoption-proposal*) adoption_proposal_supported=1 ;;
  esac
fi
if [ "$text_report_supported" -eq 1 ]; then
  # Removed first, so that a run that dies before writing one cannot
  # leave a previous invocation's report (the same runner temp serves a
  # second use of this action in one job) to be read as this one's.
  rm -f "$TEXT_REPORT"
  printf 'text-report=%s\n' "$TEXT_REPORT" >> "$GITHUB_OUTPUT"
  # --verbose and --compact-on-refusal are the two the comment has
  # always asked for: a clean run still gets the full report and its
  # token line, and a refused trust base gets the short body. Both are
  # text-only flags, so the SARIF log is untouched.
  ARGS+=(--verbose --compact-on-refusal --text-report "$TEXT_REPORT")
else
  printf 'report-fallback=true\n' >> "$GITHUB_OUTPUT"
fi

# Only when the base-ref input actually named one. Left empty, the
# umbrella reads GITHUB_BASE_REF itself and treats an empty value as
# "not a pull request", which is what a push build wants; passing
# --base unconditionally would hand it the literal ref "origin/".
if [ -n "$BASE_REF" ]; then
  ARGS+=(--base "$BASE_REF")
fi
# PULL-REQUEST MODE. On a pull_request event the rules come from the
# base branch, so the pull request cannot change what it is judged by.
#
# The BASE BRANCH's commit, and never github.sha. github.sha on a
# pull_request event is the MERGE commit, which is HEAD, and
# github.event.pull_request.head.sha is a different commit carrying
# HEAD's tree whenever the base has not moved; either one puts the
# rules back in the tree being judged. The umbrella refuses both, but
# the right ref is the one to pass rather than the one to be refused
# over.
#
# GITHUB_BASE_REF is a BRANCH NAME and Actions defines it EMPTY
# outside a pull request, so an empty value has to mean "not a pull
# request": passing --trust-base unconditionally would hand every push
# build an empty trust base and fail it closed.
# No opt-out value, on purpose. Base-ref judging is the floor rather
# than a knob, and on a pull_request event the workflow file runs from
# the pull request's own ref: a value here that switched the mode off
# would be settable by the very pull request the mode exists to judge.
if [ -n "$TRUST_BASE" ]; then
  ARGS+=(--trust-base "$TRUST_BASE")
  trust_base_passed=1
elif [ -n "${GITHUB_BASE_REF:-}" ]; then
  # THE BASE COMMIT COMES FROM THE "Fetch the trust base" STEP, which
  # holds a token that no conductor-running step holds, and it is passed as a FULL
  # COMMIT ID, never as a ref name. git resolves a name through DWIM
  # rules that include refs/tags/<name>: a pushed tag named
  # origin/<base>, or refs/conductor/trust-base, would stand in for
  # the ref. A 40- or 64-hex object id is not subject to those rules.
  # No fetch happens here and this step's environment carries no
  # token, so conductor and every gate it spawns inherit none.
  #
  # An empty id on a pull request means the fetch step did not run or
  # did not publish one. Refusing here (exit 2) is the fail-closed
  # answer: conductor is never invoked with an absent trust base.
  if [ -z "${TRUST_BASE_SHA:-}" ]; then
    echo "conductor: this is a pull request but the trust base commit was not fetched (the 'Fetch the trust base' step did not run or failed), so no gate was run and nothing was checked." >&2
    exit 2
  fi
  ARGS+=(--trust-base "$TRUST_BASE_SHA")
  trust_base_passed=1
  # THE ADOPTION PROPOSAL (issue 101): on a base with no policy, a
  # pull request that adds one is reported as a proposal, exit 0,
  # instead of refused. That is a run which enforces nothing and
  # still passes, so the flag is passed in THIS BRANCH ONLY, where
  # the trust base is the commit the fetch step published, and only
  # when all of these hold:
  #
  #  - the event is pull_request or pull_request_target. A merge
  #    queue run (merge_group) never gets it: the queue is where a
  #    required check is finally enforced, and a proposal there would
  #    be a green check on the merge itself. Nor does any other event
  #    whose workflow happens to set GITHUB_BASE_REF.
  #  - the pull request targets the repository's DEFAULT BRANCH, and
  #    that name is known. On any other branch a missing policy may
  #    be a gap (a release branch cut before the policy existed, a
  #    branch somebody made to have no policy), never a first
  #    adoption. The names are compared as text, quoted, so neither
  #    is a pattern.
  #  - the installed conductor lists the flag in the same successful
  #    help request as above. An older one exits 2 on an unknown
  #    option, and without the flag it refuses such a pull request,
  #    which is what it always did.
  #
  # Never with an explicit trust-base input (the branch above), which
  # names a ref this step did not fetch. conductor makes the rest of
  # the decision itself and refuses unless every one of its own
  # conditions holds (src/adoption-proposal.ts); on a base that has a
  # policy the flag changes nothing.
  if [ "$adoption_proposal_supported" -eq 1 ] \
    && { [ "${GITHUB_EVENT_NAME:-}" = "pull_request" ] || [ "${GITHUB_EVENT_NAME:-}" = "pull_request_target" ]; } \
    && [ -n "${DEFAULT_BRANCH:-}" ] \
    && [ "$GITHUB_BASE_REF" = "$DEFAULT_BRANCH" ]; then
    ARGS+=(--adoption-proposal)
    # Published so the render step's fallback run passes the flag
    # exactly when this run did, and never decides it a second time.
    printf 'adoption-proposal=true\n' >> "$GITHUB_OUTPUT"
  fi
fi
if [ -n "$SPEC" ]; then
  ARGS+=(--spec "$SPEC")
fi
# ADVISORY MEANS A FINDING DOES NOT BLOCK, NEVER THAT THIS STEP
# CANNOT FAIL. --advisory maps the umbrella's own exit 1 to exit 0;
# exit 2, an enabled gate that could not run, is untouched by the
# flag and still fails this step. That asymmetry is the whole fix for
# issue #36, where a crashed `npm audit signatures` read as nothing
# wrong for two days because the job carried `continue-on-error` on
# every step instead of a flag that only ever touches a FINDING's
# verdict.
#
# "${ADVISORY:-}" rather than "$ADVISORY": this step's own env mapping
# above always declares the variable, from an input that defaults to
# 'false', but the harness in tests/action.test.ts that drives this
# script directly does not have to set every env var this step reads,
# and `set -eu` would otherwise abort on the first one it left out.
if [ "${ADVISORY:-}" = "true" ]; then
  ARGS+=(--advisory)
fi
# THE PREVIEW UNDER THE PROPOSED RULES, which decides nothing: it is
# printed after the verdict line and never changes the exit status.
# Only for exactly "true", and only when the same successful help
# request that was asked about --text-report above also lists
# --preview: a conductor older than the flag exits 2 on an unknown
# option. The render step below never passes it, for the same reason:
# its fallback conductor predates --text-report, so it predates this.
if [ "${PREVIEW:-}" = "true" ] && [ "$preview_supported" -eq 1 ]; then
  ARGS+=(--preview)
fi
# Off PATH, which the install step put the runner temp on. Never
# node_modules/.bin/conductor: that is the head's own install, chosen
# by the head's own lockfile, and running it would let a pull request
# choose the program that judges it.
#
# CAPTURED, then re-raised at the very end. The verdict summary and
# output below have to be written whatever conductor said, and under
# set -e a non-zero here would end the step before they were. This
# step's exit status is conductor's own, in every state, and nothing
# after this line may change it.
#
# Run with the OIDC request variables REMOVED. A caller whose job
# grants id-token: write has the runner expose
# ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN to
# every step, and conductor and the gates it spawns have no use for
# them. (Whatever else the caller put in the job's own env is theirs:
# a job-level GH_TOKEN or GITHUB_TOKEN that the calling workflow sets
# is inherited by every step and is not stripped.)
status=0
env -u ACTIONS_ID_TOKEN_REQUEST_URL -u ACTIONS_ID_TOKEN_REQUEST_TOKEN \
  "$CONDUCTOR_BIN" "${ARGS[@]}" || status=$?

# NOTHING BELOW MAY FAIL THE STEP. errexit is off from here: a summary
# or output write that fails must not turn conductor's exit 0 into a
# failure, and the `exit "$status"` at the bottom is the only exit.
set +e
# THE C LOCALE FOR EVERYTHING BELOW, set after conductor and the gates
# have run so that they keep the runner's own. The checks below say
# "a digit", "a version character" and "printable ASCII" with bracket
# ranges ([0-9], [0-9A-Za-z.+-], [ -~]) and cap lengths with ${#var},
# and what a range holds and what a length counts are the locale's
# decision: under a UTF-8 locale the bash that macOS ships (3.2)
# takes an accented Latin letter into a glob range such as [A-Za-z]
# and counts ${#var} in characters, not bytes, and how a regex range
# treats such a letter varies by build. In the C locale a range is
# its bytes and nothing else, and a length is a count of bytes.
LC_ALL=C
if [ "$text_report_supported" -eq 1 ]; then
  # The token line is the SECOND line of the report conductor wrote,
  # read from the file and from no other source, and taken as data:
  # it is flattened to one line (CR, LF and tab to a space, the same
  # tr idiom the install step uses) before it goes anywhere near
  # GITHUB_OUTPUT or the summary, so nothing in it can start a second
  # line, whether a workflow command or another output. The report
  # can carry text from the scanned repository, which is why line 2
  # specifically is read rather than the first line that looks like a
  # token: a finding's own text could contain one.
  verdict_token=""
  if [ -f "$TEXT_REPORT" ]; then
    token_line="$(sed -n '2p' "$TEXT_REPORT")"
    case "$token_line" in
      'verdict-token: '*) verdict_token="${token_line#verdict-token: }" ;;
    esac
  fi
  verdict_token="$(printf '%s' "$verdict_token" | tr '\n\r\t' '   ' | sed 's/  */ /g')"
  # VALIDATED, against the closed set AND against the exit status, and
  # only a token that passes both is published. The report is a file
  # this step did not write; the exit status is the one thing here
  # that is conductor's own. So a token is accepted only as one of
  # these pairs: status 0 with pass, nothing-checked, advisory-blocked
  # (N) or unenforced-findings (N); status 1 with blocked (N); status 2 with
  # could-not-run. Anything else (no readable token, a token outside
  # the set, a stale or partial report, a clean report beside a
  # failed run) is replaced: could-not-run when the status is
  # non-zero, unknown when it is 0, which is a word the closed set
  # does not have and is deliberately not a pass. When the token had
  # to be replaced the report is deleted too, so the comment step
  # takes its "did not produce a report" branch rather than post a
  # report that contradicts the verdict published beside it.
  #
  # THE TWO PROPOSAL TOKENS (issue 101), proposal (N) and
  # proposal-nothing-checked, pair with status 0 and with nothing
  # else: a proposal token beside status 1 or 2 is replaced by
  # could-not-run like any other mismatch. And a proposal token is
  # accepted only when line 3 of the same report is the fixed proposal
  # line, carrying the same N: the token says "exit 0 and nothing was
  # enforced", and it is never published without the sentence that
  # says so directly under it.
  token_shape='^(pass|nothing-checked|could-not-run|proposal-nothing-checked|(advisory-blocked|unenforced-findings|blocked|proposal) \([0-9]+\))$'
  proposal_line_shape='^proposal: no \.guardrails\.yaml on the base branch, so nothing here was enforced; ([0-9]+) would block once this policy is on the base branch$'
  token_valid=0
  if [[ "$verdict_token" =~ $token_shape ]]; then
    case "$status:${verdict_token%% (*}" in
      0:pass|0:nothing-checked|0:advisory-blocked|0:unenforced-findings|1:blocked|2:could-not-run)
        token_valid=1
        ;;
      0:proposal|0:proposal-nothing-checked)
        proposal_line="$(sed -n '3p' "$TEXT_REPORT")"
        if [ "${#proposal_line}" -le 200 ] && [[ "$proposal_line" =~ $proposal_line_shape ]]; then
          if [ "$verdict_token" = "proposal-nothing-checked" ] || [ "$verdict_token" = "proposal (${BASH_REMATCH[1]})" ]; then
            token_valid=1
          fi
        fi
        ;;
    esac
  fi
  if [ "$token_valid" -ne 1 ]; then
    if [ "$status" -ne 0 ]; then
      verdict_token="could-not-run"
    else
      verdict_token="unknown"
    fi
    rm -f "$TEXT_REPORT"
  fi
  printf 'verdict=%s\n' "$verdict_token" >> "$GITHUB_OUTPUT"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf 'conductor verdict: %s\n\n' "$verdict_token" >> "$GITHUB_STEP_SUMMARY"
    if [ "$verdict_token" = "nothing-checked" ] || [ "$verdict_token" = "proposal-nothing-checked" ]; then
      printf 'No gate checked anything (none ran, or every gate that ran had nothing to check), so this exit status 0 is not a clean result. Nothing was checked.\n\n' >> "$GITHUB_STEP_SUMMARY"
    fi
    # THE HEAD BLOCK of the report: from line 3 on, the run-level fixed
    # lines and then one line per gate, read only when the token above
    # was accepted. A line is copied ONLY when the whole of it is one
    # of the closed shapes below, and the scan STOPS at the first line
    # that is not, so it never reaches a gate section. The report can
    # carry text from the scanned repository further down (a finding's
    # message can be written to look like any of these lines), which
    # is why the block is read by position and each line matched
    # whole, never searched for.
    #
    # THE RUN-LEVEL SLOT, a closed set: the present-on-base line, the
    # four intent-spec lines, the two trust-base lines, the "new in
    # this pull request" count, and the proposal, no-policy and
    # policy-removed lines (issue 101). They name no ref, branch, file or
    # token. A pass with known advisories
    # reported and not blocking must not read as spotless here, and
    # neither may a pass whose intent spec was chosen weakly, or
    # differently than before, or not at all. A later run-level line
    # is added to run_level_shape and to runLevelLines in
    # src/output-text.ts, and nowhere else. Once a per-gate line has
    # been read the slot is closed: a run-level line under a gate line
    # ends the scan.
    #
    # THE PER-GATE LINES (issue 105): ran, with the gate version, the
    # exit code and the blocking count, or did not run, with the
    # reason. Built only from conductor's own words (the five roles,
    # the five products, the could-not-run reasons, the three stages),
    # numbers, and a version of version characters, so a pull request
    # cannot write one: it cannot make a gate that did not run read as
    # one that ran. Bounded by a line count and a length check rather
    # than large regex repeat counts. An exit code is at most three
    # digits: a gate reads as ran only on an exit code its product
    # lists as clean or blocked (0, 1, 3); any other status is
    # could-not-run, and that line prints no exit code.
    if [ "$token_valid" -eq 1 ] && [ -f "$TEXT_REPORT" ]; then
      run_level_shape='^(present-on-base: [0-9]+ reported, not blocking|intent-spec: (none chosen, two or more specs matched the branch equally|none chosen, this branch chose a spec before conductor 0\.11\.0|a different spec chosen than before conductor 0\.11\.0, see the report|weak match, see the intent gate in the report)|trust-base: (refused|not given on a pull-request job), no rules were read and no gate ran|new in this pull request: [0-9]+ \(vulnerabilities gate; [0-9]+ already on the base\)|proposal: no \.guardrails\.yaml on the base branch, so nothing here was enforced; [0-9]+ would block once this policy is on the base branch|no-policy: this workflow checks nothing until \.guardrails\.yaml is on the base branch; run conductor init and merge it|policy-removed: this pull request deletes \.guardrails\.yaml; once merged, nothing is enforced on the base branch and every pull-request run is refused until a policy is back on it)$'
      gate_version='[0-9A-Za-z.+-]{1,64}'
      gate_reason='binary-missing|configured-command-missing|spawn-failed|gate-error|unparseable-output|preparation-failed|trust-base-unverified|gate-program-refused|gate-version-unsupported|report-missing|history-shallow|timed-out|lockfile-emptied|version-skew|version-unverified|lockfile-emptied-unverified|trust base refused'
      gate_shape="^gate (dependencies|secrets|intent|secrets-history|vulnerabilities) \\((dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)( ($gate_version|version unknown))?\\): (ran, (exit [0-9]{1,3}|no exit code), [0-9]{1,6} blocking(, checked nothing)?(, not enforced)?|did not run \\(($gate_reason)\\)(, the action pinned $gate_version)?(, not enforced)?|skipped \\((deferred to stage (commit|push|ci)|no contract|spec waived|spec ambiguous|--gate did not name it|head tree equals the base tree)\\)|disabled \\(enabled: false\\))\$"
      #
      # THE NAMED FINDINGS (issue 144), under the per-gate lines: one
      # count line in a closed shape, then one "finding: BLOCKING "
      # line per blocking finding named, then an optional "and N more
      # blocking". When nothing blocks the count line stands alone,
      # without its colon, and ends the block. The finding lines are
      # NOT a closed shape: a rule, a
      # path, a package name and a message are text a pull request can
      # choose. conductor escapes and caps every such field with one
      # function (summaryField, src/escape.ts), and this step does not
      # take that on trust: a finding line is copied only into a code
      # fence, only when it starts with the fixed words, is printable
      # ASCII and holds no backtick, and is otherwise replaced by a
      # placeholder. At most 25 lines. The count line's heading is a
      # closed set too; a later heading is added to findings_shape.
      # The second heading is a proposal's: what would block, never
      # what did.
      findings_shape='^(findings|would block once the policy is on the base): [0-9]{1,7} \([0-9]{1,7} blocking\)(, the first [0-9]{1,3})?:$'
      none_blocking_shape='^(findings|would block once the policy is on the base): [0-9]{1,7} \(0 blocking\)$'
      finding_shape='^finding: BLOCKING [ -~]+$'
      more_shape='^and [0-9]{1,7} more blocking$'
      #
      # THE POINTER LINE, directly under the named findings (audit
      # 2026-12-08, M1; the next-step lines and the nothing-scanned
      # lines, below, come under it): where in the report the
      # control-change count line, its "proposed" lines and the
      # verdict sentence are. The preview block, when there is one,
      # is printed directly under the verdict sentence, so its header
      # is two lines under that line. A closed shape: fixed words and
      # line numbers of at most seven digits with no leading zero (a
      # leading zero would be read as octal by the arithmetic below).
      # At most one, and only the next-step lines and the
      # nothing-scanned lines may follow it. It is how the block
      # further down reads those lines WITHOUT searching the report
      # for them.
      line_number='[1-9][0-9]{0,6}'
      control_pointer_shape="^control-changes: count at report line ($line_number); (0 proposed|($line_number) proposed, at report lines ($line_number) to ($line_number)); verdict at report line ($line_number)\$"
      #
      # THE NEXT-STEP LINES, under the pointer line (or, on a run with
      # no pointer line, under the named findings), on a blocked run:
      # one per gate that blocked, saying which gate, the two flags
      # that, added to the same command, show its full report, and
      # where the documentation says a reviewed finding is recorded.
      # A closed shape: a role (written twice, and the two must be the
      # same), a product, fixed words and ONE fixed address, a page of
      # conductor's own repository. Written only on a run whose token
      # is blocked or advisory-blocked, only for a gate whose own line
      # above says it ran, enforced, and blocked (more than 0
      # blocking, below a findings count line that names blocking
      # findings, or a non-zero exit with 0 blocking), at most one
      # per role and so at most five. They are the last lines of the
      # head block but for the nothing-scanned lines (below), so an
      # Action older than they are stops above them having read
      # everything it knows. A next-step line is read only before any
      # nothing-scanned line: one after them ends the scan.
      #
      # The summary does not copy the line: an Action user cannot add
      # flags to the command this step ran. It writes its own line
      # from the role and product the shape matched (closed sets) and
      # fixed words, pointing at where the full report is (the pull
      # request comment only on a pull request event), so every
      # character is still conductor's own and it goes out as text,
      # where the address is a link, not into a code fence.
      gate_role='dependencies|secrets|intent|secrets-history|vulnerabilities'
      next_step_docs='https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings'
      next_step_shape="^next-step: ($gate_role) \\((dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)\\) blocked\\. Full report: add --gate ($gate_role) --verbose to the same command\\. Where to record a reviewed finding: https://github\\.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook\\.md#record-reviewed-findings\$"
      next_step_lines=()
      next_step_roles=' '
      # Where the full report is: the pull request comment only on
      # the events the comment steps run on (and only when the
      # pr-comment input is true, which this step cannot see), and
      # the SARIF log on every event.
      if [ "${GITHUB_EVENT_NAME:-}" = "pull_request" ] || [ "${GITHUB_EVENT_NAME:-}" = "pull_request_target" ]; then
        next_step_where='the pull request comment when the pr-comment input is true, and the SARIF log this action wrote.'
      else
        next_step_where='the SARIF log this action wrote.'
      fi
      # 1 once a findings count line naming blocking findings was
      # read: a next-step line for a gate whose line counts blocking
      # findings is written only below one.
      findings_blocking_read=0
      #
      # THE NOTHING-SCANNED LINES, the last of the head block: gates
      # that ran clean on an empty staged set, or that reported 0
      # files scanned (src/output-text.ts#nothingScannedLines). Fixed
      # words and a count, at most two, read only directly after the
      # next-step lines, or with none of those directly after the
      # pointer line, or on a run with no pointer directly after the
      # findings block (or the gate lines when there is none). They
      # sit there, below everything an Action of 1.1.0 or earlier
      # reads, because that Action stops at the first head-block line
      # it does not know: anywhere higher would cost it the gate
      # rows, the findings or the pointer. Believed only when the
      # line under them is the report's count line, which conductor
      # prints directly under the head block, so one placed anywhere
      # else (between two gate rows, say) is never copied. Copied to
      # the summary above the gate rows, with the run-level lines.
      nothing_scanned_shape='^nothing-scanned: (nothing is staged, so [0-9]+ gate\(s\) run on the staged set had nothing to scan|[0-9]+ gate\(s\) reported 0 files scanned)$'
      report_count_shape='^conductor run: [0-9]+ gate\(s\), [0-9]+ finding\(s\)$'
      nothing_scanned_lines=()
      nothing_scanned_pending=()
      gate_lines=()
      findings_lines=()
      finding_total=0
      head_line_number=0
      # Where the scan is: 0 above the findings block, 1 inside it,
      # 2 below it, where the pointer line is read, at most one, and
      # 3 below that, where only next-step lines and then
      # nothing-scanned lines are read.
      head_stage=0
      # The last line of the head block that was read and accepted.
      # A pointer is believed only when it points below it.
      head_end=2
      control_count_at=""
      control_proposed=0
      control_first=0
      control_last=0
      verdict_at=""
      # 1 when the head block carried a "trust-base: refused" or
      # "trust-base: not given" run-level line: no rules were read,
      # so conductor writes no pointer line and none is owed.
      trust_base_no_rules=0
      while IFS= read -r head_line || [ -n "$head_line" ]; do
        head_line_number=$((head_line_number + 1))
        if [ "$head_line_number" -le 2 ]; then
          continue
        fi
        if [ "$head_line_number" -gt 100 ] || [ "${#head_line}" -gt 600 ]; then
          break
        fi
        if [ "$head_stage" -eq 1 ]; then
          # Inside the findings block: finding lines, then the one
          # line that may close it. Anything else is read as the
          # pointer line or ends the scan.
          if [[ "$head_line" == 'finding: '* ]]; then
            finding_total=$((finding_total + 1))
            if [ "$finding_total" -le 25 ]; then
              if [[ "$head_line" == *'`'* ]] || ! [[ "$head_line" =~ $finding_shape ]]; then
                findings_lines+=('finding: (line omitted: unsafe characters)')
              else
                findings_lines+=("$head_line")
              fi
            fi
            head_end="$head_line_number"
            continue
          fi
          head_stage=2
          if [[ "$head_line" =~ $more_shape ]]; then
            findings_lines+=("$head_line")
            head_end="$head_line_number"
            continue
          fi
        elif [ "$head_stage" -eq 0 ]; then
          if [ "${#gate_lines[@]}" -eq 0 ] && [[ "$head_line" =~ $run_level_shape ]]; then
            printf '%s\n\n' "$head_line" >> "$GITHUB_STEP_SUMMARY"
            if [[ "$head_line" == 'trust-base: '* ]]; then
              trust_base_no_rules=1
            fi
            head_end="$head_line_number"
            continue
          elif [[ "$head_line" =~ $gate_shape ]]; then
            gate_lines+=("$head_line")
            head_end="$head_line_number"
            continue
          elif [[ "$head_line" =~ $findings_shape ]]; then
            findings_lines+=("$head_line")
            findings_blocking_read=1
            head_stage=1
            head_end="$head_line_number"
            continue
          elif [[ "$head_line" =~ $none_blocking_shape ]]; then
            findings_lines+=("$head_line")
            head_stage=2
            head_end="$head_line_number"
            continue
          fi
          head_stage=2
        fi
        # Below the findings block: the pointer line, at most one and
        # only as the first line here, then the next-step lines, then
        # the nothing-scanned lines. The first line that is none of
        # them ends the scan.
        if [ "$head_stage" -eq 2 ]; then
          head_stage=3
          if [[ "$head_line" =~ $control_pointer_shape ]]; then
            control_count_at="${BASH_REMATCH[1]}"
            # Empty for "0 proposed", where the three groups took no
            # part in the match.
            if [ -n "${BASH_REMATCH[3]:-}" ]; then
              control_proposed="${BASH_REMATCH[3]}"
              control_first="${BASH_REMATCH[4]}"
              control_last="${BASH_REMATCH[5]}"
            fi
            verdict_at="${BASH_REMATCH[6]}"
            head_end="$head_line_number"
            continue
          fi
        fi
        # A next-step line: the closed shape whole, the same role in
        # both places, on a run whose token says it blocked, for a
        # gate whose own line above says it ran, enforced, and
        # blocked, and a role not already read. At most five: there
        # are five roles. A gate's line says it blocked in one of two
        # ways, the two ways the renderer counts a gate as blocked:
        # more than 0 blocking, under a findings count line that
        # names blocking findings, or a non-zero exit with 0 blocking
        # (a gate that blocked by its exit status alone, whose
        # findings line, if any, names none). The line alone cannot
        # tell that second way from an exit the renderer does not
        # count (a vulnerabilities gate under present-on-base:
        # report); it is the renderer that prints a next-step line
        # only for a gate it counted, and the step checks only that
        # the gate's line does not contradict it. A line of the shape
        # that fails these is not written and the scan goes on to the
        # next line: the shape is closed, so passing over it reads
        # nothing a pull request wrote, and one gate's line cannot
        # hide another's. Only above the nothing-scanned lines, which
        # close the head block: a next-step line under one ends the
        # scan, and the nothing-scanned lines read so far, no longer
        # directly above the count line, are not copied.
        if [ "${#nothing_scanned_pending[@]}" -eq 0 ] && [[ "$head_line" =~ $next_step_shape ]]; then
          if [ "${#next_step_lines[@]}" -lt 5 ] && [[ "$verdict_token" == 'blocked ('* || "$verdict_token" == 'advisory-blocked ('* ]] && [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[3]}" ]; then
            next_step_role="${BASH_REMATCH[1]}"
            next_step_product="${BASH_REMATCH[2]}"
            # Role and product are closed sets of letters and hyphens,
            # so they are safe in a regex as they are.
            next_step_gate_head="^gate $next_step_role \\($next_step_product( $gate_version| version unknown)?\\): ran, "
            next_step_counted_shape="$next_step_gate_head(exit [0-9]{1,3}|no exit code), [1-9][0-9]{0,5} blocking(, checked nothing)?\$"
            next_step_exit_shape="${next_step_gate_head}exit [1-9][0-9]{0,2}, 0 blocking(, checked nothing)?\$"
            next_step_listed=0
            for gate_line in "${gate_lines[@]}"; do
              if [[ "$gate_line" =~ $next_step_exit_shape ]] || { [ "$findings_blocking_read" -eq 1 ] && [[ "$gate_line" =~ $next_step_counted_shape ]]; }; then
                next_step_listed=1
              fi
            done
            if [ "$next_step_listed" -eq 1 ] && [[ "$next_step_roles" != *" $next_step_role "* ]]; then
              next_step_roles="$next_step_roles$next_step_role "
              next_step_lines+=("next-step: $next_step_role ($next_step_product) blocked. Full report: $next_step_where Where to record a reviewed finding: $next_step_docs")
            fi
          fi
          head_end="$head_line_number"
          continue
        fi
        # The nothing-scanned lines, last: at most two, believed only
        # when the report's count line is directly under them.
        if [ "${#gate_lines[@]}" -gt 0 ] && [ "${#nothing_scanned_pending[@]}" -lt 2 ] && [[ "$head_line" =~ $nothing_scanned_shape ]]; then
          nothing_scanned_pending+=("$head_line")
          continue
        fi
        if [ "${#nothing_scanned_pending[@]}" -gt 0 ] && [[ "$head_line" =~ $report_count_shape ]]; then
          nothing_scanned_lines=("${nothing_scanned_pending[@]}")
          head_end=$((head_line_number - 1))
        fi
        break
      done < "$TEXT_REPORT"
      if [ "${#nothing_scanned_lines[@]}" -gt 0 ]; then
        for nothing_scanned_line in "${nothing_scanned_lines[@]}"; do
          printf '%s\n\n' "$nothing_scanned_line" >> "$GITHUB_STEP_SUMMARY"
        done
      fi
      if [ "${#gate_lines[@]}" -gt 0 ]; then
        {
          printf 'gates:\n\n```text\n'
          for gate_line in "${gate_lines[@]}"; do
            printf '%s\n' "$gate_line"
          done
          printf '```\n\n'
        } >> "$GITHUB_STEP_SUMMARY"
      fi
      if [ "${#findings_lines[@]}" -gt 0 ]; then
        {
          printf '```text\n'
          for findings_line in "${findings_lines[@]}"; do
            printf '%s\n' "$findings_line"
          done
          printf '```\n\n'
        } >> "$GITHUB_STEP_SUMMARY"
      fi
      # The next step for each gate that blocked, as text: every
      # character of these lines is this step's own words and the
      # role and product the closed shape above matched, and the
      # address in them is a link only outside a code fence.
      if [ "${#next_step_lines[@]}" -gt 0 ]; then
        for next_step_line in "${next_step_lines[@]}"; do
          printf '%s\n\n' "$next_step_line" >> "$GITHUB_STEP_SUMMARY"
        done
      fi
      # The pull-request control changes: the report's count line and
      # its "  proposed  <product>" lines, READ AT THE LINE NUMBERS THE
      # HEAD BLOCK GAVE and nowhere else (audit 2026-12-08, M1). This
      # block used to look through the whole report for lines of those
      # shapes, and a pull request can put text of any shape into the
      # report below the head block (a dependency name, an allow
      # value, a file name), so a line it wrote could be taken for the
      # count, counted as a proposal, or end the search before the
      # real lines were reached. Now no line is taken for what it
      # looks like: conductor says which lines they are, in a closed
      # shape in the head block, and a line elsewhere in the report is
      # never read here whatever it says.
      #
      # The lines at those numbers are still checked, since the report
      # is a file this step did not write: each is matched whole; the
      # product must be one of the six fixed names (bounded by length
      # checks rather than large regex repeat counts, which some regex
      # libraries cap at 255); a rest holding a backtick, a CR or
      # anything outside printable ASCII is replaced by a placeholder
      # and never copied, since the block is a code fence. A line that
      # is not what the pointer said it would be is replaced by a
      # placeholder too: it is never dropped in silence, because the
      # head block said a control change is there. At most 50 lines,
      # and each copied line is cut to 1000 bytes, its last three
      # "..." (the marker summaryField in src/escape.ts uses), so the
      # block is at most about 51 KB: GitHub drops a step summary over
      # 1 MiB whole, verdict included, and an allow value a pull
      # request writes has no length of its own (review of M1).
      # The count line has two leads: rules from the ref, or, on a run
      # of the policy the pull request adds, no policy on the ref.
      #
      # A pointer is used only when it is consistent: the count line
      # below the head block, the proposed lines below the count line
      # and as many as the pointer says, the verdict line below
      # both. One that is not is dropped, and the summary says the
      # control changes could not be read.
      count_shape='^  pull-request mode: (rules from [ -_a-~]{1,200}\.|no policy on [ -_a-~]{1,200}; this run previews the policy this pull request adds\.) [0-9]+ control change\(s\) [ -_a-~]*\.$'
      proposed_shape='^  proposed  (conductor|dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner) +(.*)$'
      printable_shape='^[ -~]*$'
      # The preview: the line two under the verdict line must be the
      # header, whole, and only the one line right after it is read,
      # to be copied below if it has the fixed shape.
      preview_header='Preview under the proposed rules (does not affect the verdict)'
      preview_shape='^preview: [0-9]+ gate\(s\), [0-9]+ finding\(s\), [0-9]+ could-not-run$'
      preview_line=""
      proposal_count_line=""
      proposal_lines=()
      control_unreadable=0
      preview_at=""
      if [ -n "$control_count_at" ]; then
        if [ "$control_count_at" -le "$head_end" ] || [ "$verdict_at" -le "$control_count_at" ] || [ "$verdict_at" -le "$control_last" ]; then
          control_unreadable=1
        elif [ "$control_proposed" -gt 0 ] && { [ "$control_first" -le "$control_count_at" ] || [ "$control_last" -lt "$control_first" ] || [ "$((control_last - control_first + 1))" -ne "$control_proposed" ]; }; then
          control_unreadable=1
        fi
        if [ "$control_unreadable" -eq 1 ]; then
          control_count_at=""
          control_proposed=0
          control_first=0
          control_last=0
        else
          preview_at=$((verdict_at + 2))
        fi
      fi
      # The last line this block has any reason to read.
      report_read_to=0
      if [ -n "$preview_at" ]; then
        report_read_to=$((preview_at + 1))
      fi
      report_line_number=0
      preview_header_found=0
      if [ "$report_read_to" -gt 0 ]; then
        while IFS= read -r report_line || [ -n "$report_line" ]; do
          report_line_number=$((report_line_number + 1))
          if [ "$report_line_number" -gt "$report_read_to" ]; then
            break
          fi
          if [ -n "$control_count_at" ] && [ "$report_line_number" -eq "$control_count_at" ]; then
            if [ "${#report_line}" -le 700 ] && [[ "$report_line" =~ $count_shape ]]; then
              proposal_count_line="${report_line#  }"
            else
              proposal_count_line='(count line omitted: not in its fixed shape; read the report)'
            fi
          elif [ "$control_proposed" -gt 0 ] && [ "$report_line_number" -ge "$control_first" ] && [ "$report_line_number" -le "$control_last" ]; then
            if [ "${#proposal_lines[@]}" -lt 50 ]; then
              if [[ "$report_line" =~ $proposed_shape ]]; then
                proposal_product="${BASH_REMATCH[1]}"
                proposal_rest="${BASH_REMATCH[2]}"
                if [[ "$proposal_rest" == *'`'* ]] || ! [[ "$proposal_rest" =~ $printable_shape ]]; then
                  proposal_lines+=("proposed  ${proposal_product}  (line omitted: unsafe characters)")
                else
                  proposal_copy="${report_line#  }"
                  if [ "${#proposal_copy}" -gt 1000 ]; then
                    proposal_copy="${proposal_copy:0:997}..."
                  fi
                  proposal_lines+=("$proposal_copy")
                fi
              else
                proposal_lines+=('proposed  (line omitted: not a proposed line; read the report)')
              fi
            fi
          elif [ -n "$preview_at" ] && [ "$report_line_number" -eq "$preview_at" ]; then
            if [ "$report_line" = "$preview_header" ]; then
              preview_header_found=1
            fi
          elif [ "$preview_header_found" -eq 1 ] && [ "$report_line_number" -eq "$((preview_at + 1))" ]; then
            if [ "${#report_line}" -le 200 ] && [[ "$report_line" =~ $preview_shape ]]; then
              preview_line="$report_line"
            fi
          fi
        done < "$TEXT_REPORT"
      fi
      # A report that ends before a line the pointer named: said, not
      # skipped.
      if [ -n "$control_count_at" ] && [ -z "$proposal_count_line" ]; then
        proposal_count_line='(count line omitted: not in its fixed shape; read the report)'
      fi
      if [ "$control_unreadable" -eq 1 ]; then
        printf 'control changes:\n\n```text\n(could not be read from the report: its head block names lines that cannot be the control changes; read the report)\n```\n\n' >> "$GITHUB_STEP_SUMMARY"
      elif [ -z "$control_count_at" ] && [ "$trust_base_passed" -eq 1 ] && [ "$trust_base_no_rules" -eq 0 ]; then
        # NO POINTER ON A RUN HANDED A TRUST BASE (audit 2026-12-08,
        # review of M1). conductor writes the pointer line on every
        # report of a run that read its rules from a trust base, and
        # only there (src/output-text.ts, renderText); a refused or
        # not-given trust base reads no rules, prints its fixed
        # "trust-base:" line in the head block instead, and owes none.
        # Any other run handed one and showing no pointer is an older
        # conductor that does not write it, or a newer one whose head
        # block holds a line this Action's shapes do not know, so the
        # scan ended above it. Either way the control changes are in
        # the report and were not read: said, never left out in
        # silence. A run with no trust base has no pointer to miss,
        # and shows nothing here.
        printf 'control changes:\n\n```text\n(could not be read from the report: its head block does not say where they are; read the report)\n```\n\n' >> "$GITHUB_STEP_SUMMARY"
      elif [ -n "$control_count_at" ]; then
        {
          printf 'control changes:\n\n```text\n'
          printf '%s\n' "$proposal_count_line"
          if [ "${#proposal_lines[@]}" -gt 0 ]; then
            for proposal_line in "${proposal_lines[@]}"; do
              printf '%s\n' "$proposal_line"
            done
          fi
          if [ "${#proposal_lines[@]}" -lt "$control_proposed" ] && [ "${#proposal_lines[@]}" -lt 50 ]; then
            printf '(%s proposed line(s) missing from the report; read the report)\n' "$((control_proposed - ${#proposal_lines[@]}))"
          elif [ "$control_proposed" -gt 50 ]; then
            printf '(%s more in the report)\n' "$((control_proposed - 50))"
          fi
          printf '```\n\n'
        } >> "$GITHUB_STEP_SUMMARY"
      fi
      # The preview's count line only, in its own fence, and only in
      # the fixed shape matched above: everything else in the preview
      # block is gate text run under head-proposed keys.
      if [ -n "$preview_line" ]; then
        printf 'preview under the proposed rules:\n\n```text\n%s\n```\n\n' "$preview_line" >> "$GITHUB_STEP_SUMMARY"
      fi
    fi
  fi
fi
# SARIF WRITTEN, NOT UPLOADED (issue 104). This action never uploads
# the log itself; the caller's github/codeql-action/upload-sarif step
# does, and on a private repository with code scanning off nothing
# reads it. Said in the log and the summary so nobody assumes it was
# read. Only when the file is actually there and non-empty: a run
# that died before writing one has nothing to point at.
#
# The PATH IS AN INPUT, and on a pull_request event the workflow file
# comes from the pull request's own ref, so it is data: printed only
# when the whole of it is printable ASCII with no backtick and at
# most 200 bytes (the C locale above makes that a byte count), and
# replaced by a fixed phrase otherwise. The log line starts with
# "conductor:", so it can never start a workflow command.
if [ -s "$OUTPUT" ]; then
  sarif_shape='^[ -~]+$'
  sarif_log="the path in this step's sarif output"
  sarif_summary="$sarif_log"
  if [ "${#SARIF_PATH}" -le 200 ] && [[ "$SARIF_PATH" =~ $sarif_shape ]] && [[ "$SARIF_PATH" != *'`'* ]]; then
    sarif_log="$SARIF_PATH"
    sarif_summary="\`$SARIF_PATH\`"
  fi
  sarif_upload_hint='To read it in code scanning, add a github/codeql-action/upload-sarif step with if: always() after this one, as in the Quick start section of the conductor README.'
  printf 'conductor: SARIF written to %s, not uploaded by this action. %s\n' "$sarif_log" "$sarif_upload_hint"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf 'SARIF written to %s, not uploaded by this action. %s\n\n' "$sarif_summary" "$sarif_upload_hint" >> "$GITHUB_STEP_SUMMARY"
  fi
fi
exit "$status"
