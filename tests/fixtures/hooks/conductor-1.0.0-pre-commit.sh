#!/bin/sh
# Guardrail pre-commit hook. guardrails-managed-hook: v1
# Installed by "conductor init". Remove it with "conductor init --revert".
#
# No "set -e" of its own, and written to survive somebody else's. Under
# "set -e" a shell exits at the failing command before its status can be
# captured, which keeps the exit code but loses the explanatory line, so a
# blocked commit prints nothing about why. husky's dispatcher runs this
# file as "sh -e", so every command allowed to fail is in a condition
# context rather than standing alone.
#
# "command -v" rather than "which": "which" is not in POSIX, is absent from
# some minimal images, and reports success in some shells for a builtin
# that is not an executable.

# A conductor installed only as a devDependency of this repository is not
# on PATH, and was invisible to its own hook until this line existed: every
# commit reported the umbrella missing and blocked, which is the right
# answer to the wrong question. The root comes from git rather than from
# the working directory: git runs a pre-commit hook from the top level
# today, but a hook invoked by hand or by another manager can start in a
# subdirectory, where a relative "node_modules/.bin" points at nothing.
conductor_no_git=0
if command -v git >/dev/null 2>&1; then
  conductor_root=$(git rev-parse --show-toplevel 2>/dev/null) || conductor_root=""
  if [ -n "$conductor_root" ] && [ -d "$conductor_root/node_modules/.bin" ]; then
    PATH="$conductor_root/node_modules/.bin:$PATH"
    export PATH
  fi
else
  # Without git the root cannot be found, so node_modules/.bin cannot be
  # looked in, so a conductor installed only there is invisible. That is a
  # different fact from "conductor is not installed", and saying the second
  # one sends the reader off to reinstall a tool that may already be sitting
  # in the repository.
  conductor_no_git=1
fi

if ! command -v conductor >/dev/null 2>&1; then
  if [ "$conductor_no_git" -eq 1 ]; then
    echo "conductor: git is not on this hook's PATH, so the repository's node_modules/.bin could not be located and no conductor was found there or on PATH. This commit was NOT checked by any guardrail gate." >&2
  else
    echo "conductor: command not found, so this commit was NOT checked by any guardrail gate. Install the umbrella, or run 'conductor init --revert' to remove this hook." >&2
  fi
  exit 1
fi

# --stage commit, not every stage. A pre-commit hook IS the commit stopping
# point, and the gates are split across stopping points on ceremony rather
# than on runtime: the dependency and secret gates are silent until they
# find something, while the intent gate wants a contract approved before the
# work starts, which is a per-task human step and belongs at a pull request.
# Running everything here is what makes a team disable the hook.
conductor_status=0
conductor run --staged --stage commit || conductor_status=$?

# One message per exit code, not one message for both. The comment below
# says collapsing 2 into 1 would report findings never looked for, and a
# single human-readable line saying "commit blocked" for both did exactly
# that: exit 2 means a gate could not run, so nothing was checked, and
# calling that a blocked commit describes a decision nobody made.
#
# No line mentions a bypass flag. Every gate already has a recorded,
# reviewable, scoped escape: an allow entry, an ignore path, a baseline, or
# enforce: false in .guardrails.yaml. A bypass skips every gate invisibly,
# including the ones that would have caught something unrelated to the
# finding somebody disagreed with, and leaves no trace of the decision.
if [ "$conductor_status" -eq 1 ]; then
  echo "conductor: a gate blocked this commit. Review the report above. If you disagree with a finding, record the decision where the next reader can see it: an allow entry, an ignore path, or a baseline in that gate's own configuration, or enforce: false for the gate in .guardrails.yaml." >&2
elif [ "$conductor_status" -eq 126 ] || [ "$conductor_status" -eq 127 ]; then
  # The shell's own two statuses for a command that was found and did not
  # start: 127 when its interpreter is missing ("env: node: No such file or
  # directory", the usual shape in a shell with a stripped PATH and a global
  # install) and 126 when it cannot be executed. conductor itself never
  # exits with either. No gate was involved, so the line below must not say
  # one could not run: that sends the reader to look for a gate.
  echo "conductor: conductor itself could not start (exit status $conductor_status), so NOTHING was checked: no gate ran, and no gate is at fault. The usual cause is that node is not on the PATH of the shell that runs git. Put node on that PATH, or run 'conductor init --revert' to remove this hook." >&2
elif [ "$conductor_status" -ne 0 ]; then
  # "If there is a report above" rather than "the report above". This branch
  # also catches an umbrella that crashed, and a status with no output at
  # all is one of the shapes that reaches here. Sending somebody to read a
  # report that was never printed makes them hunt for output rather than for
  # the gate.
  echo "conductor: a gate could not run, so NOTHING was checked and this commit was not verified by any gate. If there is a report above, it names the gate and says why. Fix that before committing." >&2
fi

# Passed straight through. 1 means a gate blocked; 2 means a gate could not
# run at all; 126 and 127 mean conductor did not start. Collapsing 2 into 1
# would report findings never looked for. Every one of them blocks the commit.
exit "$conductor_status"
