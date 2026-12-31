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
conductor_private_gid=''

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
  conductor_root=$(git -c safe.bareRepository=explicit rev-parse --show-toplevel 2>/dev/null) || conductor_root=""
else
  # Without git the root cannot be found, so node_modules/.bin cannot be
  # looked in, so a conductor installed only there is invisible. That is a
  # different fact from "conductor is not installed", and saying the second
  # one sends the reader off to reinstall a tool that may already be sitting
  # in the repository.
  conductor_no_git=1
fi

# EVERY RECORDED PATH THIS HOOK WILL USE IS CHECKED AGAIN HERE, AT EACH
# COMMIT (issue 242), before anything below changes PATH, so the "id" and
# "find" used are the ones on the PATH the hook was given and never ones in
# a recorded directory. init checked the owner and mode of each path it
# recorded once; a path removed since (a cleaner under a shared /tmp) can
# be made again by another local user. So
# every prefix of each path, the path itself up to "/", must not be a
# symbolic link, must be owned by the user running this hook or by root,
# and must not be writable by everyone without the sticky bit; a directory
# this hook puts on PATH (the node's own, the install, the command
# directory) must not be writable by everyone at all, which a second
# "find" over those alone tests (issue 255). Group write is tested here
# too (issue 269), with the same admitted groups init used: wheel or admin
# on Darwin, the private gid recorded at init on Linux, and no group write
# elsewhere. The recorded gid is read only as a decimal with no leading
# zero, the form init writes: any other value, 0 included, admits no group.
# No getent runs at commit. A PATH directory that is
# group-writable by any other group is refused even with the sticky bit;
# an ancestor with the sticky bit is left alone, as for write by everyone.
# A path that fails is not used: the install and the command
# directory are not put on PATH, the node's directory is not either, and a
# failed node or entry falls back to the conductor on PATH, as a gone one
# does, naming the path. Whether each path is there is decided once, when
# the list is built: a path that was not there then is never used in this
# run, even if it is there by the time it would be, and the nearest
# directory above it that is there is checked instead, since that is where
# it could be made; this narrows the window between check and use and does
# not close it. "find" and "id" are the ones on PATH, else /usr/bin's, else
# /bin's. When neither place has one of them, one line says the recorded
# paths could not be checked, and they count as failed, as they do when
# one is found and fails. The entry and the install are not checked when
# they would not be used: the checkout's own node_modules/.bin/conductor
# runs, or the checkout has a node_modules/.bin of its own, as decided here,
# before the check; everything below acts on that decision and does not ask
# again, so a recorded install or entry that was not checked because of it
# is never used. Skipped under
# Git for Windows, whose sh says so in OSTYPE or MSYSTEM.
conductor_own=0
if [ -n "$conductor_root" ] && [ -x "$conductor_root/node_modules/.bin/conductor" ]; then
  conductor_own=1
fi
conductor_use_bin=0
if [ -n "$conductor_root" ] && [ -d "$conductor_root/node_modules/.bin" ]; then
  :
elif [ -n "$conductor_bin" ] && [ -d "$conductor_bin" ]; then
  conductor_use_bin=1
fi
conductor_unchecked=0
case "${OSTYPE:-}" in
  msys*|cygwin*|win32*) conductor_unchecked=1 ;;
esac
if [ -n "${MSYSTEM:-}" ]; then
  conductor_unchecked=1
fi
# Whether a recorded value names something there, a dangling link included.
conductor_there() {
  [ -n "$1" ] && { [ -e "$1" ] || [ -L "$1" ]; }
}
# The path and each directory above it, one per line, then "/".
conductor_prefixes() {
  conductor_p=$1
  while [ -n "$conductor_p" ]; do
    printf '%s\n' "$conductor_p"
    conductor_p=${conductor_p%/*}
  done
  printf '%s\n' /
}
# The "$1" this hook runs: the one on PATH, else /usr/bin's, else /bin's.
# Fails, printing nothing, when there is none of them.
conductor_tool() {
  if conductor_t=$(command -v "$1" 2>/dev/null) && [ -n "$conductor_t" ]; then
    printf '%s' "$conductor_t"
    return 0
  fi
  for conductor_t in "/usr/bin/$1" "/bin/$1"; do
    if [ -f "$conductor_t" ] && [ -x "$conductor_t" ]; then
      printf '%s' "$conductor_t"
      return 0
    fi
  done
  return 1
}
# Adds the prefixes of the recorded path $1 to the list and succeeds when
# it is there. When it is not, adds those of the nearest directory above it
# that is, where it could be made, and fails: it is not used in this run.
conductor_list=""
conductor_add() {
  if [ -z "$1" ]; then
    return 1
  fi
  if conductor_there "$1"; then
    conductor_list="$conductor_list$(conductor_prefixes "$1")
"
    return 0
  fi
  conductor_a=$1
  while [ -n "$conductor_a" ]; do
    conductor_b=${conductor_a%/*}
    if [ "$conductor_b" = "$conductor_a" ]; then
      break
    fi
    conductor_a=$conductor_b
    if conductor_there "${conductor_a:-/}"; then
      conductor_list="$conductor_list$(conductor_prefixes "$conductor_a")
"
      break
    fi
  done
  return 1
}
conductor_verified=0
conductor_no_tools=0
conductor_failed=""
conductor_node_seen=0
conductor_entry_seen=0
conductor_bin_seen=0
conductor_command_dir_seen=0
if [ "$conductor_unchecked" -eq 0 ]; then
  if conductor_add "$conductor_node"; then
    conductor_node_seen=1
  fi
  if [ "$conductor_own" -eq 0 ] && conductor_add "$conductor_entry"; then
    conductor_entry_seen=1
  fi
  if [ "$conductor_use_bin" -eq 1 ] && conductor_add "$conductor_bin"; then
    conductor_bin_seen=1
  fi
  if conductor_add "$conductor_command_dir"; then
    conductor_command_dir_seen=1
  fi
  # The directories among them this hook puts on PATH: the node's own, the
  # install and the command directory. The sticky bit stops a file in one
  # being replaced by another account, not a new one being added, and a
  # gate is found by name, so these must not be writable by everyone at all
  # (issue 255).
  conductor_path_dirs=""
  if [ "$conductor_node_seen" -eq 1 ] && [ -n "${conductor_node%/*}" ]; then
    conductor_path_dirs="${conductor_node%/*}
"
  fi
  if [ "$conductor_bin_seen" -eq 1 ]; then
    conductor_path_dirs="$conductor_path_dirs$conductor_bin
"
  fi
  if [ "$conductor_command_dir_seen" -eq 1 ]; then
    conductor_path_dirs="$conductor_path_dirs$conductor_command_dir
"
  fi
  if [ -z "$conductor_list" ]; then
    :
  elif conductor_find=$(conductor_tool find) && conductor_id=$(conductor_tool id); then
    if conductor_uid=$("$conductor_id" -u 2>/dev/null); then
      case "$conductor_uid" in
        ''|*[!0-9]*) ;;
        *)
          conductor_uname=""
          if conductor_uname_bin=$(conductor_tool uname); then
            conductor_uname=$("$conductor_uname_bin" -s 2>/dev/null) || conductor_uname=""
          fi
          conductor_admit_group=0
          conductor_admit_gid=""
          case "$conductor_uname" in
            Darwin) conductor_admit_group=1 ;;
            Linux)
              case "$conductor_private_gid" in
                ''|*[!0-9]*|0*) ;;
                *) conductor_admit_group=1; conductor_admit_gid=$conductor_private_gid ;;
              esac
              ;;
          esac
          if conductor_failed=$(
            IFS='
'
            set -f
            set -- $conductor_list
            "$conductor_find" "$@" -prune \( -type l -o \( ! -user "$conductor_uid" ! -user 0 \) -o \( -perm -0002 \( ! -perm -1000 -o ! -type d \) \) \) -print 2>/dev/null
          ) && conductor_open=$(
            IFS='
'
            set -f
            set -- $conductor_path_dirs
            [ "$#" -eq 0 ] || "$conductor_find" "$@" -prune -perm -0002 -print 2>/dev/null
          ) && conductor_group=$(
            IFS='
'
            set -f
            set -- $conductor_list
            if [ "$conductor_admit_group" -eq 1 ] && [ -z "$conductor_admit_gid" ]; then
              "$conductor_find" "$@" -prune -perm -0020 \( ! -perm -1000 -o ! -type d \) ! -group 0 ! -group 80 -print 2>/dev/null
            elif [ "$conductor_admit_group" -eq 1 ]; then
              "$conductor_find" "$@" -prune -perm -0020 \( ! -perm -1000 -o ! -type d \) ! -group "$conductor_admit_gid" -print 2>/dev/null
            else
              "$conductor_find" "$@" -prune -perm -0020 \( ! -perm -1000 -o ! -type d \) -print 2>/dev/null
            fi
          ) && conductor_group_open=$(
            IFS='
'
            set -f
            set -- $conductor_path_dirs
            if [ "$#" -eq 0 ]; then
              :
            elif [ "$conductor_admit_group" -eq 1 ] && [ -z "$conductor_admit_gid" ]; then
              "$conductor_find" "$@" -prune -perm -0020 ! -group 0 ! -group 80 -print 2>/dev/null
            elif [ "$conductor_admit_group" -eq 1 ]; then
              "$conductor_find" "$@" -prune -perm -0020 ! -group "$conductor_admit_gid" -print 2>/dev/null
            else
              "$conductor_find" "$@" -prune -perm -0020 -print 2>/dev/null
            fi
          ); then
            conductor_failed="$conductor_failed
$conductor_open
$conductor_group
$conductor_group_open"
            conductor_verified=1
          fi
          ;;
      esac
    fi
  else
    printf '%s\n' "conductor: the paths recorded at init could not be checked, because find or id was not found on PATH, in /usr/bin or in /bin, so they are not used." >&2
    conductor_no_tools=1
  fi
fi
# Why the recorded path $1 is not used, or nothing when it may be: that it
# could not be checked, that it was not there when it was checked ($2 is
# not 1), or the prefix find printed that it, or the directory above it
# where it could be made, is under.
conductor_unsafe() {
  if [ "$conductor_unchecked" -eq 1 ] || [ -z "$1" ]; then
    return 0
  fi
  if [ "$conductor_no_tools" -eq 1 ]; then
    printf '%s' "could not be checked, because find or id was not found, so it is not used"
    return 0
  fi
  if [ "$conductor_verified" -ne 1 ]; then
    printf '%s' "could not be checked (find or id failed), so it is not used"
    return 0
  fi
  IFS='
'
  set -f
  for conductor_f in $conductor_failed; do
    case "$1" in
      "$conductor_f"|"$conductor_f"/*) ;;
      *) [ "$conductor_f" = / ] || continue ;;
    esac
    if [ "$2" -eq 1 ]; then
      printf '%s' "is not used: $conductor_f is a symbolic link, is owned by a user other than you or root, or is writable by everyone without the sticky bit (or at all, for a directory this hook puts on PATH), or is writable by a group that admits other accounts"
    else
      printf '%s' "was not there when this hook checked it, so it is not used, and $conductor_f, where it could be made, is a symbolic link, is owned by a user other than you or root, or is writable by everyone without the sticky bit, or is writable by a group that admits other accounts"
    fi
    return 0
  done
  if [ "$2" -ne 1 ]; then
    printf '%s' "was not there when this hook checked it, so it is not used"
  fi
  return 0
}
conductor_node_unsafe=$(conductor_unsafe "$conductor_node" "$conductor_node_seen")
conductor_entry_unsafe=""
if [ "$conductor_own" -eq 0 ]; then
  conductor_entry_unsafe=$(conductor_unsafe "$conductor_entry" "$conductor_entry_seen")
fi
conductor_bin_unsafe=""
if [ "$conductor_use_bin" -eq 1 ]; then
  conductor_bin_unsafe=$(conductor_unsafe "$conductor_bin" "$conductor_bin_seen")
fi
conductor_command_dir_unsafe=$(conductor_unsafe "$conductor_command_dir" "$conductor_command_dir_seen")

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
  case "$conductor_root/node_modules/.bin" in
    *:*) printf '%s\n' "conductor: this checkout's node_modules/.bin holds a ':', so it is not put on PATH." >&2 ;;
    *) PATH="$conductor_root/node_modules/.bin${PATH:+:$PATH}" ;;
  esac
elif [ "$conductor_use_bin" -eq 1 ] && [ -d "$conductor_bin" ]; then
  if [ -z "$conductor_bin_unsafe" ]; then
    case "$conductor_bin" in
      *:*) printf '%s\n' "conductor: the install recorded at init, $conductor_bin, holds a ':', so it is not put on PATH." >&2 ;;
      *) PATH="$conductor_bin${PATH:+:$PATH}" ;;
    esac
  else
    [ "$conductor_no_tools" -eq 1 ] || printf '%s\n' "conductor: the install recorded at init, $conductor_bin, $conductor_bin_unsafe, so it is not put on PATH." >&2
  fi
fi
conductor_node_off_path=0
if [ -n "$conductor_node" ] && [ -x "$conductor_node" ]; then
  if [ -n "$conductor_node_unsafe" ]; then
    if [ "$conductor_own" -eq 1 ]; then
      [ "$conductor_no_tools" -eq 1 ] || printf '%s\n' "conductor: the node recorded at init, $conductor_node, $conductor_node_unsafe, so its directory is not put on PATH." >&2
    fi
  else
    conductor_node_dir=${conductor_node%/*}
    case "$conductor_node_dir" in
      ''|*:*) conductor_node_off_path=1 ;;
      *) PATH="${PATH:+$PATH:}$conductor_node_dir" ;;
    esac
  fi
fi
if [ -n "$conductor_command_dir" ] && [ -d "$conductor_command_dir" ]; then
  if [ -n "$conductor_command_dir_unsafe" ]; then
    [ "$conductor_no_tools" -eq 1 ] || printf '%s\n' "conductor: the command directory recorded at init, $conductor_command_dir, $conductor_command_dir_unsafe, so it is not put on PATH, and a gate found only there is reported missing." >&2
  else
    case "$conductor_command_dir" in
      *:*) ;;
      *) PATH="${PATH:+$PATH:}$conductor_command_dir" ;;
    esac
  fi
else
  case "$conductor_command_dir_unsafe" in
    *'where it could be made'*) printf '%s\n' "conductor: the command directory recorded at init, $conductor_command_dir, $conductor_command_dir_unsafe." >&2 ;;
  esac
fi
export PATH

# Which conductor runs. The checkout's own node_modules/.bin/conductor wins,
# as in 1.0.0: a repository's pinned devDependency is never overridden by a
# runtime recorded elsewhere. The recorded pair runs only when the checkout
# has no conductor of its own; otherwise, and when a recorded path is gone
# or not executable, conductor is looked up on PATH. Whether the checkout
# has one is what was decided before the check (conductor_own), not asked
# again: the entry was not checked when it had one, so it is never used
# when that conductor is gone since.
conductor_recorded=0
conductor_gone=""
if [ "$conductor_own" -eq 1 ]; then
  :
elif [ -n "$conductor_node" ]; then
  if [ ! -e "$conductor_node" ]; then
    case "$conductor_node_unsafe" in
      *'where it could be made'*) conductor_gone="the node recorded at init, $conductor_node, $conductor_node_unsafe" ;;
      *) conductor_gone="the node recorded at init, $conductor_node, is gone" ;;
    esac
  elif [ ! -x "$conductor_node" ]; then
    conductor_gone="the node recorded at init, $conductor_node, is not executable"
  elif [ ! -f "$conductor_entry" ]; then
    case "$conductor_entry_unsafe" in
      *'where it could be made'*) conductor_gone="the conductor recorded at init, $conductor_entry, $conductor_entry_unsafe" ;;
      *) conductor_gone="the conductor recorded at init, $conductor_entry, is gone" ;;
    esac
  elif [ -n "$conductor_node_unsafe" ]; then
    conductor_gone="the node recorded at init, $conductor_node, $conductor_node_unsafe"
  elif [ -n "$conductor_entry_unsafe" ]; then
    conductor_gone="the conductor recorded at init, $conductor_entry, $conductor_entry_unsafe"
  else
    conductor_recorded=1
  fi
fi

# A hook that cannot run says so on its LAST line, in one sentence: that it
# could not run, why, and the fix, naming the path or the install that is
# missing. Last, so a caller that keeps only the tail of the output still
# has it. It exits 1 and the commit is blocked: never 0, as if clean. The
# colon in a checkout's node_modules/.bin is the reason given only when that
# directory is there (issue 239): a checkout with none gets the usual
# advice, whatever its path holds.
if [ "$conductor_recorded" -eq 0 ]; then
  if ! command -v conductor >/dev/null 2>&1; then
    case "$conductor_gone" in
      *'because find or id was not found'*) conductor_gone_unchecked=1 ;;
      *) conductor_gone_unchecked=0 ;;
    esac
    if [ "$conductor_gone_unchecked" -eq 1 ]; then
      printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: the paths recorded at init could not be checked, because find or id was not found on PATH, in /usr/bin or in /bin, and no conductor is in node_modules/.bin or on this hook's PATH; fix: put find and id, or conductor, on this hook's PATH." >&2
    elif [ -n "$conductor_gone" ]; then
      printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: $conductor_gone, and no conductor is in node_modules/.bin or on this hook's PATH; fix: re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
    elif [ "$conductor_no_git" -eq 1 ]; then
      printf '%s\n' "conductor: git is not on this hook's PATH, so this commit was NOT checked by any guardrail gate: without git the repository's node_modules/.bin cannot be located, and no conductor is on PATH; fix: put git on that PATH, or re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
    else
      conductor_where="$conductor_root/node_modules/.bin"
      conductor_colon=0
      if [ ! -d "$conductor_where" ]; then
        conductor_where="$conductor_where (this checkout has no node_modules)"
      else
        case "$conductor_where" in
          *:*) conductor_colon=1 ;;
        esac
      fi
      case "$conductor_colon" in
        1) printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: this checkout's node_modules/.bin holds a ':', so it is not put on PATH, and no conductor is on this hook's PATH; fix: move the checkout to a path with no colon, or re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2 ;;
        *) printf '%s\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: no conductor is in $conductor_where or on this hook's PATH; fix: install @vaultcompass/conductor and re-run 'conductor init --hook' from a shell where it runs, so this hook records the node and conductor to use, or run 'conductor init --revert' to remove this hook." >&2 ;;
      esac
    fi
    exit 1
  fi
  case "$conductor_gone" in
    ''|*'because find or id was not found'*) ;;
    *) printf '%s\n' "conductor: $conductor_gone, so this hook runs the conductor found on PATH instead; re-run 'conductor init --hook' to record the current one." >&2 ;;
  esac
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
