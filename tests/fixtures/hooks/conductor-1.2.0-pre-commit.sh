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

# THE RUNTIME "conductor init --hook" RECORDED (issue 215): the node and the
# conductor entry point that ran it on this machine, so a commit does not
# depend on the committer's PATH. An agent shell that loaded no version
# manager has no node on PATH, a stale node can come first, and a fresh
# worktree has no node_modules; worktrees share this file, so an absolute
# path to the install init ran from is what makes one work. Empty when init
# recorded nothing, and then conductor is found on PATH as before.
#
# Paths on one machine, so they are written only into a hook file under the
# git directory, which nothing tracks, and nothing the repository carries
# decides them. A recorded path that is gone falls back to PATH, and failing
# that blocks the commit and names the path.
conductor_node=''
conductor_entry=''
conductor_bin=''
conductor_command_dir=''

# A conductor installed only as a devDependency of this repository is not
# on PATH, and was invisible to its own hook until this line existed: every
# commit reported the umbrella missing and blocked, which is the right
# answer to the wrong question. The root comes from git rather than from
# the working directory: git runs a pre-commit hook from the top level
# today, but a hook invoked by hand or by another manager can start in a
# subdirectory, where a relative "node_modules/.bin" points at nothing.
conductor_no_git=0
conductor_root=""
if command -v git >/dev/null 2>&1; then
  conductor_root=$(git rev-parse --show-toplevel 2>/dev/null) || conductor_root=""
else
  # Without git the root cannot be found, so node_modules/.bin cannot be
  # looked in, so a conductor installed only there is invisible. That is a
  # different fact from "conductor is not installed", and saying the second
  # one sends the reader off to reinstall a tool that may already be sitting
  # in the repository.
  conductor_no_git=1
fi

# PATH, first match wins, in the order 1.0.0 had with two additions (issue
# 215): this checkout's node_modules/.bin; else, only when the checkout has
# none, the recorded install's (a fresh worktree); then the PATH the hook was
# given; then the recorded node's own directory, so a gate or a shim
# started through "#!/usr/bin/env node" finds a node when PATH has none,
# without shadowing anything 1.0.0 found first; then, LAST (issue 229), the
# directory of the conductor command that ran init, where a global install
# (a custom npm prefix) keeps the gates, so they are found from a shell
# whose PATH lacks that directory, again without shadowing anything found
# earlier. A directory that is empty (a node at /) or holds the separator is
# never added, and an empty PATH gets no separator from a directory added
# before or after it: either would put a relative or empty entry, the
# current directory, on PATH. The recorded
# node still runs by its absolute path below.
if [ -n "$conductor_root" ] && [ -d "$conductor_root/node_modules/.bin" ]; then
  PATH="$conductor_root/node_modules/.bin${PATH:+:$PATH}"
elif [ -n "$conductor_bin" ] && [ -d "$conductor_bin" ]; then
  PATH="$conductor_bin${PATH:+:$PATH}"
fi
conductor_node_off_path=0
if [ -n "$conductor_node" ] && [ -x "$conductor_node" ]; then
  conductor_node_dir=${conductor_node%/*}
  case "$conductor_node_dir" in
    ''|*:*) conductor_node_off_path=1 ;;
    *) PATH="${PATH:+$PATH:}$conductor_node_dir" ;;
  esac
fi
if [ -n "$conductor_command_dir" ] && [ -d "$conductor_command_dir" ]; then
  case "$conductor_command_dir" in
    *:*) ;;
    *) PATH="${PATH:+$PATH:}$conductor_command_dir" ;;
  esac
fi
export PATH

# Which conductor runs. The checkout's own node_modules/.bin/conductor wins,
# as in 1.0.0: a repository's pinned devDependency is never overridden by a
# runtime recorded elsewhere. The recorded pair runs only when the checkout
# has no conductor of its own; otherwise, and when a recorded path is gone
# or not executable, conductor is looked up on PATH.
conductor_recorded=0
conductor_gone=""
if [ -n "$conductor_root" ] && [ -x "$conductor_root/node_modules/.bin/conductor" ]; then
  :
elif [ -n "$conductor_node" ]; then
  if [ ! -e "$conductor_node" ]; then
    conductor_gone="the node recorded at init, $conductor_node, is gone"
  elif [ ! -x "$conductor_node" ]; then
    conductor_gone="the node recorded at init, $conductor_node, is not executable"
  elif [ ! -f "$conductor_entry" ]; then
    conductor_gone="the conductor recorded at init, $conductor_entry, is gone"
  else
    conductor_recorded=1
  fi
fi

# A hook that cannot run says so on its LAST line, in one sentence: that it
# could not run, why, and the fix, naming the path or the install that is
# missing. Last, so a caller that keeps only the tail of the output still
# has it. It exits 1 and the commit is blocked: never 0, as if clean.
if [ "$conductor_recorded" -eq 0 ]; then
  if ! command -v conductor >/dev/null 2>&1; then
    if [ -n "$conductor_gone" ]; then
      printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: $conductor_gone, and no conductor is in node_modules/.bin or on this hook's PATH; fix: re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
    elif [ "$conductor_no_git" -eq 1 ]; then
      printf '%s\n' "conductor: git is not on this hook's PATH, so this commit was NOT checked by any guardrail gate: without git the repository's node_modules/.bin cannot be located, and no conductor is on PATH; fix: put git on that PATH, or re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
    else
      conductor_where="$conductor_root/node_modules/.bin"
      if [ ! -d "$conductor_where" ]; then
        conductor_where="$conductor_where (this checkout has no node_modules)"
      fi
      printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: no conductor is in $conductor_where or on this hook's PATH; fix: install @vaultcompass/conductor and re-run 'conductor init --hook' from a shell where it runs, so this hook records the node and conductor to use, or run 'conductor init --revert' to remove this hook." >&2
    fi
    exit 1
  fi
  if [ -n "$conductor_gone" ]; then
    printf '%s\n' "conductor: $conductor_gone, so this hook runs the conductor found on PATH instead; re-run 'conductor init --hook' to record the current one." >&2
  fi
fi

# --stage commit, not every stage. A pre-commit hook IS the commit stopping
# point, and the gates are split across stopping points on ceremony rather
# than on runtime: the dependency and secret gates are silent until they
# find something, while the intent gate wants a contract approved before the
# work starts, which is a per-task human step and belongs at a pull request.
# Running everything here is what makes a team disable the hook.
conductor_status=0
if [ "$conductor_recorded" -eq 1 ]; then
  "$conductor_node" "$conductor_entry" run --staged --stage commit || conductor_status=$?
else
  conductor run --staged --stage commit || conductor_status=$?
fi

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
  # one could not run: that sends the reader to look for a gate. One
  # sentence, last, with the fix (issue 215).
  if [ "$conductor_recorded" -eq 1 ]; then
    conductor_why="the node recorded at init, $conductor_node, could not start $conductor_entry"
    conductor_fix="re-run 'conductor init --hook' from a shell where conductor runs, so this hook records a node that does"
  elif [ "$conductor_node_off_path" -eq 1 ]; then
    # Re-running init records the same node, whose directory still cannot
    # go on PATH, so that is not the fix here.
    conductor_why="the node recorded at init, $conductor_node, is in a directory that cannot go on PATH (it holds a ':' or is the root), and the conductor found needs a node on PATH"
    conductor_fix="put a node on the PATH of the shell that runs git, or install node at a path with no ':' in its directory and re-run 'conductor init --hook'"
  else
    conductor_why="the usual cause is that node is not on the PATH of the shell that runs git"
    conductor_fix="re-run 'conductor init --hook' from a shell where conductor runs, so this hook records that node and no longer needs PATH, or run 'conductor init --revert' to remove this hook"
  fi
  printf '%s\n' "conductor: conductor itself could not start (exit status $conductor_status), so NOTHING was checked: no gate ran and no gate is at fault; $conductor_why; fix: $conductor_fix." >&2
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
