// `conductor init`: one policy file, one manifest, and with --hook one
// pre-commit hook.
//
// The manifest is what makes --revert honest. Without one, "undo the init"
// means guessing which files were the tool's, and a tool that guesses about
// deletion in somebody's repository has to be wrong only once.
//
// Four properties are the whole point, and three of them are bugs some tool
// in this family has actually shipped:
//
//  1. FAIL CLOSED. A missing umbrella binary blocks the commit. The
//     tempting alternative, warning and letting the commit through so a
//     teammate without the tool is not stuck, means the gate is silently
//     absent exactly where it is most likely to be absent, and a guardrail
//     that is off when the tool is missing is a guardrail an attacker turns
//     off by making the tool missing.
//
//  2. PRESERVE THE EXIT CODE. 2 means a gate could not run; 1 means a gate
//     blocked. A hook written the natural way, `if conductor run; then exit
//     0; fi; exit 1`, collapses 2 into 1 and reports findings that were
//     never looked for.
//
//  3. A RELATIVE core.hooksPath RESOLVES AGAINST THE WORKTREE ROOT, not
//     against the .git directory. A sibling tool resolved it against the
//     .git directory and the test that covered the case asserted the same
//     wrong location, so the two agreed with each other and neither was
//     checked against git. The test here drives a real commit instead.
//
//  4. NEVER STACK A SECOND HOOK. If a gate already installed its own
//     pre-commit hook, adding the umbrella's alongside it means that gate
//     runs twice and its findings appear twice. Init reports the collision
//     and stops, or replaces the gate's hook when told to adopt it.
//
//  5. NEVER WRITE INTO A HOOK MANAGER'S GENERATED DIRECTORY. Where git
//     looks and where the hook a human maintains lives are not always the
//     same file. husky 9 sets core.hooksPath to .husky/_, a generated and
//     gitignored directory it rewrites on every install; the file git
//     executes there is a dispatcher that execs the TRACKED hook one
//     directory up. Reading the dispatcher reports the repository's real
//     gate hook as foreign, so --adopt cannot adopt it, and writing the
//     dispatcher puts the umbrella hook somewhere the next install deletes
//     without a word. Found by running this tool against a real husky 9
//     repository, which is the only way it could have been found: every
//     fixture in the suite agreed with the code.
//
//     The recognition rule is structural and nothing else: the hooks
//     directory is named `_` and its parent is named `.husky`. Only husky
//     creates that path. See huskyDirectoryFor for why neither the content
//     of the executed file nor the presence of husky's shim is allowed to
//     join the rule: the first fires against husky 8's tracked hook and
//     points init at the repository root, and the second fails exactly
//     after a `git clean -xdf` has removed the gitignored generated
//     directory, which is the state this whole property exists to survive.
//
//  6. A MANAGER WHOSE HOOK TEXT LIVES IN package.json IS REFUSED, AND THE
//     DECLARATION IS THE SIGNAL. simple-git-hooks and yorkie generate
//     .git/hooks/pre-commit from a key in package.json and rewrite it on
//     every install, and neither has a tracked file to write instead. What
//     makes them different from lefthook is that the declaration is there
//     BEFORE the manager has ever run: a fresh clone has no generated hook
//     to read, and that is exactly the state somebody runs init in. So the
//     package.json key is checked as well as the file, and either one alone
//     is enough. Found by running this tool against two of the eight public
//     repositories in a dogfood run: both would have taken the umbrella hook
//     and lost it at the next install, with the manifest still recording it
//     as installed. See detectManagedHook and declaredManagedHooks.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { breakHashMarker, escapeNonAscii, oneLine } from './escape.js';
import { insideDotGit, repositoryInFiles, repositoryInFilesMessage } from './git.js';
import type { Product } from './policy.js';

import {
  DEP_GUARD_HOOK_MARKER,
  INTENT_GUARD_HOOK_MARKER,
  MANAGED_HOOK_MARKER,
  declaredHusky,
  declaredHuskyVersion,
  freshHuskyDetail,
  declaredManagedHooks,
  detectGateHook,
  detectGeneratedHook,
  detectManagedHook,
  editedManagedGuidance,
  foreignGuidance,
  foreignHuskyNote,
  gateHookGuidance,
  gatesInHook,
  generatedHookGuidance,
  huskyDirectoryFor,
  huskyShimPresent,
  inactiveHuskyFix,
  managedHooksGuidance,
} from './init-hook-detect.js';
import type { HookManager, ManagedDeclaration, ManagedHookManager } from './init-hook-detect.js';

import {
  MANIFEST_RELATIVE_PATH,
  manifestPathInsideRepo,
  readIfExists,
  readManifest,
  recordedHookSha,
  sha256,
} from './init-manifest.js';
import type { Manifest, ManifestFile } from './init-manifest.js';

import {
  adoptNotes,
  adoptRefusalFor,
  commitWarnings,
  hookRefusalFor,
  lockfileNotes,
  lookupNotes,
  policyInEffect,
} from './init-commit-check.js';
import type { HookSituation, PolicyInEffect } from './init-commit-check.js';
import { POLICY_FILE_NAME, renderPolicy } from './init-policy.js';
import { GATE_ROLES, PRODUCT_FOR_ROLE } from './policy.js';
import type { Policy } from './policy.js';
import { profileFor } from './products.js';

export {
  MANAGED_HOOK_MARKER,
  MANIFEST_RELATIVE_PATH,
  DEP_GUARD_HOOK_MARKER,
  INTENT_GUARD_HOOK_MARKER,
  POLICY_FILE_NAME,
  renderPolicy,
};
export type { HookManager, ManagedHookManager };

/**
 * The node and conductor entry point a hook runs, recorded at init (issue
 * 215), plus the install's node_modules/.bin a worktree with none of its own
 * falls back to, and the directory of the conductor command that ran init
 * (issue 229), where a global install keeps the gates beside it. Absolute
 * paths on ONE machine, so they are written only into a hook file under the
 * git directory, which git never tracks.
 */
export interface RecordedRuntime {
  node: string;
  entry: string;
  bin: string | null;
  commandDir: string | null;
  /**
   * The Linux private gid init proved, as digits, or null when none was
   * proved or the platform is not Linux (issue 269). The hook admits group
   * write for this gid without calling getent at commit.
   */
  privateGid?: string | null;
}

/** A value as one single-quoted shell word: nothing in it is ever expanded. */
function shellWord(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A path to show in a command line: as it is when plain, else as shellWord. */
function displayWord(value: string): string {
  return /^[A-Za-z0-9_./@%+=,-]+$/.test(value) ? value : shellWord(value);
}

/**
 * A path as printable ASCII on one line, with no "##[" in it (oneLine,
 * escapeNonAscii, then breakHashMarker: src/escape.ts).
 */
function escapedPath(value: string): string {
  return breakHashMarker(escapeNonAscii(oneLine(value)));
}

/**
 * A path a commit may have chosen, to show in a sentence: escaped, and in
 * quotes unless it is plain, so words in a name do not read as the
 * sentence's own. Never for a command: an escaped path names another file.
 */
function printedPath(value: string): string {
  return displayWord(escapedPath(value));
}

/**
 * The hook text. With no runtime it is the hook every earlier release wrote
 * apart from the lines below that changed, and it finds conductor through
 * node_modules/.bin and PATH alone.
 */
export function renderHook(runtime: RecordedRuntime | null): string {
  return `#!/bin/sh
# Guardrail pre-commit hook. ${MANAGED_HOOK_MARKER}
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
conductor_node=${shellWord(runtime?.node ?? '')}
conductor_entry=${shellWord(runtime?.entry ?? '')}
conductor_bin=${shellWord(runtime?.bin ?? '')}
conductor_command_dir=${shellWord(runtime?.commandDir ?? '')}
conductor_private_gid=${shellWord(runtime?.privateGid ?? '')}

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
case "\${OSTYPE:-}" in
  msys*|cygwin*|win32*) conductor_unchecked=1 ;;
esac
if [ -n "\${MSYSTEM:-}" ]; then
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
    printf '%s\\n' "$conductor_p"
    conductor_p=\${conductor_p%/*}
  done
  printf '%s\\n' /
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
    conductor_b=\${conductor_a%/*}
    if [ "$conductor_b" = "$conductor_a" ]; then
      break
    fi
    conductor_a=$conductor_b
    if conductor_there "\${conductor_a:-/}"; then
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
  if [ "$conductor_node_seen" -eq 1 ] && [ -n "\${conductor_node%/*}" ]; then
    conductor_path_dirs="\${conductor_node%/*}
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
            "$conductor_find" "$@" -prune \\( -type l -o \\( ! -user "$conductor_uid" ! -user 0 \\) -o \\( -perm -0002 \\( ! -perm -1000 -o ! -type d \\) \\) \\) -print 2>/dev/null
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
              "$conductor_find" "$@" -prune -perm -0020 \\( ! -perm -1000 -o ! -type d \\) ! -group 0 ! -group 80 -print 2>/dev/null
            elif [ "$conductor_admit_group" -eq 1 ]; then
              "$conductor_find" "$@" -prune -perm -0020 \\( ! -perm -1000 -o ! -type d \\) ! -group "$conductor_admit_gid" -print 2>/dev/null
            else
              "$conductor_find" "$@" -prune -perm -0020 \\( ! -perm -1000 -o ! -type d \\) -print 2>/dev/null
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
    printf '%s\\n' "conductor: the paths recorded at init could not be checked, because find or id was not found on PATH, in /usr/bin or in /bin, so they are not used." >&2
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
    *:*) printf '%s\\n' "conductor: this checkout's node_modules/.bin holds a ':', so it is not put on PATH." >&2 ;;
    *) PATH="$conductor_root/node_modules/.bin\${PATH:+:$PATH}" ;;
  esac
elif [ "$conductor_use_bin" -eq 1 ] && [ -d "$conductor_bin" ]; then
  if [ -z "$conductor_bin_unsafe" ]; then
    case "$conductor_bin" in
      *:*) printf '%s\\n' "conductor: the install recorded at init, $conductor_bin, holds a ':', so it is not put on PATH." >&2 ;;
      *) PATH="$conductor_bin\${PATH:+:$PATH}" ;;
    esac
  else
    [ "$conductor_no_tools" -eq 1 ] || printf '%s\\n' "conductor: the install recorded at init, $conductor_bin, $conductor_bin_unsafe, so it is not put on PATH." >&2
  fi
fi
conductor_node_off_path=0
if [ -n "$conductor_node" ] && [ -x "$conductor_node" ]; then
  if [ -n "$conductor_node_unsafe" ]; then
    if [ "$conductor_own" -eq 1 ]; then
      [ "$conductor_no_tools" -eq 1 ] || printf '%s\\n' "conductor: the node recorded at init, $conductor_node, $conductor_node_unsafe, so its directory is not put on PATH." >&2
    fi
  else
    conductor_node_dir=\${conductor_node%/*}
    case "$conductor_node_dir" in
      ''|*:*) conductor_node_off_path=1 ;;
      *) PATH="\${PATH:+$PATH:}$conductor_node_dir" ;;
    esac
  fi
fi
if [ -n "$conductor_command_dir" ] && [ -d "$conductor_command_dir" ]; then
  if [ -n "$conductor_command_dir_unsafe" ]; then
    [ "$conductor_no_tools" -eq 1 ] || printf '%s\\n' "conductor: the command directory recorded at init, $conductor_command_dir, $conductor_command_dir_unsafe, so it is not put on PATH, and a gate found only there is reported missing." >&2
  else
    case "$conductor_command_dir" in
      *:*) ;;
      *) PATH="\${PATH:+$PATH:}$conductor_command_dir" ;;
    esac
  fi
else
  case "$conductor_command_dir_unsafe" in
    *'where it could be made'*) printf '%s\\n' "conductor: the command directory recorded at init, $conductor_command_dir, $conductor_command_dir_unsafe." >&2 ;;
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
      printf '%s\\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: the paths recorded at init could not be checked, because find or id was not found on PATH, in /usr/bin or in /bin, and no conductor is in node_modules/.bin or on this hook's PATH; fix: put find and id, or conductor, on this hook's PATH." >&2
    elif [ -n "$conductor_gone" ]; then
      printf '%s\\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: $conductor_gone, and no conductor is in node_modules/.bin or on this hook's PATH; fix: re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
    elif [ "$conductor_no_git" -eq 1 ]; then
      printf '%s\\n' "conductor: git is not on this hook's PATH, so this commit was NOT checked by any guardrail gate: without git the repository's node_modules/.bin cannot be located, and no conductor is on PATH; fix: put git on that PATH, or re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2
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
        1) printf '%s\\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: this checkout's node_modules/.bin holds a ':', so it is not put on PATH, and no conductor is on this hook's PATH; fix: move the checkout to a path with no colon, or re-run 'conductor init --hook' from a shell where conductor runs, so this hook records the node and conductor to use." >&2 ;;
        *) printf '%s\\n' "conductor: command not found, so this commit was NOT checked by any guardrail gate: no conductor is in $conductor_where or on this hook's PATH; fix: install @vaultcompass/conductor and re-run 'conductor init --hook' from a shell where it runs, so this hook records the node and conductor to use, or run 'conductor init --revert' to remove this hook." >&2 ;;
      esac
    fi
    exit 1
  fi
  case "$conductor_gone" in
    ''|*'because find or id was not found'*) ;;
    *) printf '%s\\n' "conductor: $conductor_gone, so this hook runs the conductor found on PATH instead; re-run 'conductor init --hook' to record the current one." >&2 ;;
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
# that: exit 2 means a gate could not run, so the commit is not verified,
# and calling that a blocked commit describes a decision nobody made. The
# exit 2 line does not say nothing was checked: another gate may have run,
# and what it reported above stands, though never as a clean result.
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
  printf '%s\\n' "conductor: conductor itself could not start (exit status $conductor_status), so NOTHING was checked: no gate ran and no gate is at fault; $conductor_why; fix: $conductor_fix." >&2
elif [ "$conductor_status" -ne 0 ]; then
  # "If there is a report above" rather than "the report above". This branch
  # also catches an umbrella that crashed, and a status with no output at
  # all is one of the shapes that reaches here. Sending somebody to read a
  # report that was never printed makes them hunt for output rather than for
  # the gate.
  echo "conductor: a gate could not run, so this commit was NOT verified: what any other gate reported above stands, but is not a clean result. If there is a report above, it says why. Fix that before committing." >&2
fi

# Passed straight through. 1 means a gate blocked; 2 means a gate could not
# run at all; 126 and 127 mean conductor did not start. Collapsing 2 into 1
# would report findings never looked for. Every one of them blocks the commit.
exit "$conductor_status"
`;
}

/** The hook with nothing recorded: what a hook in a tracked file always is. */
const HOOK = renderHook(null);

/**
 * The digests of hook bodies a released conductor wrote, byte for byte.
 * The manifest is the usual record of which hook is the umbrella's, but a
 * git clean removes .guardrails with it, and an unedited hook from a
 * release must then still read as an older conductor's rather than as
 * somebody's edit. 1.0.0's body is tests/fixtures/hooks/conductor-1.0.0-pre-commit.sh.
 */
const PREVIOUS_HOOK_SHA256: ReadonlySet<string> = new Set([
  // 1.0.0
  'bfedf3019c3b067ed6af3e1d6c6047595676263c3a76f0ae5a0c444b50922916',
  // 1.1.0, with nothing recorded: tests/fixtures/hooks/conductor-1.1.0-pre-commit.sh.
  // A 1.1.0 hook that recorded a runtime is compared with its recorded
  // lines emptied (previousConductorHookSha256).
  'a4024cf360a9c70aefceb8794aa4fc48afe3d97f52ed6a6f19b5ba8a829c62bf',
  // 1.2.0, with nothing recorded: tests/fixtures/hooks/conductor-1.2.0-pre-commit.sh,
  // the last body before the hook re-checked its recorded paths (issue 242).
  // Compared the same way, its four recorded lines emptied.
  '65a47d534a675080bb258f504b9efb10c313188cd3292413daa04efe5735d219',
  // 1.2.1, with nothing recorded: tests/fixtures/hooks/conductor-1.2.1-pre-commit.sh,
  // the last body before init applied the owner and mode rule to the node,
  // the entry and the install (issue 255). Compared with its four recorded
  // lines emptied, as 1.2.0's is.
  '2194a714a3644578e50a4585609c66cf4bdf46e4decdf78dd0df6a11d3137c6e',
  // 1.2.2, with nothing recorded: tests/fixtures/hooks/conductor-1.2.2-pre-commit.sh,
  // the last body before the hook re-checked group write at commit (issue 269).
  // Compared with its four recorded lines emptied, as 1.2.1's is.
  '6f97dc3795538ef34afde3404506dce5a9ababcd3813e8479edd2fee9257d598',
  // 1.2.3 through 1.4.0, with nothing recorded: tests/fixtures/hooks/conductor-1.4.0-pre-commit.sh,
  // the last body before the hook's git call carried safe.bareRepository.
  // Compared with its five recorded lines emptied.
  '6723cb0d9ec5fdcf9ddd8474359bc4af27057fed36b75a8b7cd9e9ac6ec8352c',
  // 1.5.0, with nothing recorded: tests/fixtures/hooks/conductor-1.5.0-pre-commit.sh,
  // the last body before the exit 2 line stopped saying nothing was checked
  // when another gate ran. Compared with its five recorded lines emptied, as
  // 1.4.0's is.
  '0996bd0acb96f55f8e7ee7755163d76bd490e68500837673e1c68fdf509a7193',
]);

type RecordedName = 'node' | 'entry' | 'bin' | 'command_dir' | 'private_gid';

const RECORDED_NAMES: readonly RecordedName[] = ['node', 'entry', 'bin', 'command_dir', 'private_gid'];

/** One `conductor_<name>=` line: one or more single-quoted words, nothing unquoted. */
function recordedLine(name: RecordedName): RegExp {
  return new RegExp(`^conductor_${name}=((?:'[^']*'|\\\\')+)$`, 'm');
}

// eslint-disable-next-line no-control-regex
const RECORDED_CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/**
 * Whether every recorded line present in a hook holds, unquoted, either
 * nothing, an absolute path with no control character, or for private_gid
 * a decimal gid with no leading zero: the only values recordRuntime
 * records (it resolves every path with realpathSync.native and refuses
 * control characters), and so the only ones any released conductor wrote.
 * A relative value, or one spanning lines, is an edit.
 */
function recordedValuesPlausible(text: string): boolean {
  return RECORDED_NAMES.every((name) => {
    const value = recordedValue(text, name);
    if (value === undefined || value === '') {
      return true;
    }
    if (name === 'private_gid') {
      return /^[1-9][0-9]*$/.test(value);
    }
    return path.isAbsolute(value) && !RECORDED_CONTROL_CHARACTER.test(value);
  });
}

/** The value of one `conductor_<name>=` line of a hook, unquoted, or undefined. */
function recordedValue(text: string, name: RecordedName): string | undefined {
  const line = recordedLine(name).exec(text);
  if (line === null) {
    return undefined;
  }
  return (line[1] ?? '').replace(/'([^']*)'|\\'/g, (_whole, quoted: string | undefined) => quoted ?? "'");
}

/**
 * The digest of a hook with the value on each of its recorded lines emptied
 * (issue 229): what a released body that recorded a runtime (1.1.0) reads
 * as when compared with PREVIOUS_HOOK_SHA256. Only a line that is exactly
 * `conductor_<name>=` and one or more single-quoted shell words is emptied,
 * and only when every value is one recordRuntime could have written
 * (recordedValuesPlausible), else null; every other byte still has to
 * match a released body.
 */
function previousConductorHookSha256(text: string): string | null {
  if (!recordedValuesPlausible(text)) {
    return null;
  }
  let cleared = text;
  for (const name of RECORDED_NAMES) {
    cleared = cleared.replace(recordedLine(name), `conductor_${name}=''`);
  }
  return sha256(cleared);
}

/**
 * Whether a hook is exactly what this version's renderHook writes for the
 * values on its own recorded lines (issues 215, 229 and 269): conductor's
 * hook, whatever node it recorded. The digest with those lines normalised.
 */
function isCurrentConductorHook(text: string): boolean {
  const node = recordedValue(text, 'node');
  const entry = recordedValue(text, 'entry');
  const bin = recordedValue(text, 'bin');
  const commandDir = recordedValue(text, 'command_dir');
  const privateGid = recordedValue(text, 'private_gid');
  if (
    node === undefined ||
    entry === undefined ||
    bin === undefined ||
    commandDir === undefined ||
    privateGid === undefined ||
    !recordedValuesPlausible(text)
  ) {
    return false;
  }
  const runtime =
    node === '' && entry === '' && bin === '' && commandDir === '' && privateGid === ''
      ? null
      : {
          node,
          entry,
          bin: bin === '' ? null : bin,
          commandDir: commandDir === '' ? null : commandDir,
          privateGid: privateGid === '' ? null : privateGid,
        };
  return renderHook(runtime) === text;
}

export type ConflictReason =
  | 'not-a-git-repository'
  | 'foreign-hook'
  | 'gate-hook'
  | 'generated-hook'
  /**
   * A manager whose hook text lives in package.json owns this file:
   * simple-git-hooks or yorkie. Distinct from generated-hook because the
   * remedy is different -- there is no config file of the manager's own to
   * point at, only a key in package.json that conductor will not write.
   */
  | 'managed-hooks'
  | 'hooks-path-outside-repository'
  /**
   * --hook from a linked worktree with no core.hooksPath (issue 215). git
   * runs the main checkout's hooks for every worktree, which is outside
   * this worktree's root, so the hook is refused with the command to run
   * from the main checkout instead.
   */
  | 'linked-worktree'
  /**
   * --hook under a policy file by which a commit would run no gate, or one
   * that does not parse, so init cannot tell. Either way the hook is refused:
   * the first would let every commit through with nothing checked.
   */
  | 'no-commit-stage-gate'
  /**
   * --adopt would replace a gate's own hook, which stops a commit, while the
   * policy file does not run that gate at commit and enforce it.
   */
  | 'adopt-would-drop-gate'
  /**
   * A path recorded in the manifest resolves outside the repository. The
   * manifest is a committed, untrusted file, so revert and apply refuse any
   * path in it that is not contained rather than writing or deleting where it
   * points.
   */
  | 'manifest-path-outside-repository'
  /**
   * git tracks the manifest (it is in the index or in HEAD), so it is a file
   * a commit can say anything in, and revert will not act on it at all.
   */
  | 'manifest-tracked'
  /**
   * A path recorded in the manifest resolves inside the git directory, the
   * common git directory or the hooks directory, and is not the hook path
   * init itself computes. A file there is git's own state or code git runs.
   */
  | 'manifest-path-in-git-directory'
  /**
   * The manifest's adopted.path is not the hook path init itself computes,
   * so revert will not write the adopted content there.
   */
  | 'manifest-adopted-path-not-hook'
  /**
   * The manifest's own path does not resolve to .guardrails/manifest.json
   * under the repository root, spelled exactly: a case variant on a
   * case-insensitive file system, or a .guardrails that is a link. git may
   * track that spelling while the lower-case one reads as untracked.
   */
  | 'manifest-not-at-its-path'
  /**
   * A kind 'hook' entry in the manifest is not a hook path init computes for
   * this repository, so it cannot say whether init's hook is gone.
   */
  | 'manifest-hook-path-not-hook'
  /**
   * A manifest entry that is not a kind 'hook' entry names one of init's own
   * hook paths. Only a hook entry, under the marker rule, may remove a hook;
   * a policy entry with the hook's digest would otherwise delete it.
   */
  | 'manifest-entry-at-hook-path'
  /**
   * Something is at the hook path where revert would restore an adopted
   * hook. It is never written over; the adopted content stays in the
   * manifest.
   */
  | 'adopted-restore-blocked'
  | 'no-manifest'
  | 'manifest-unreadable'
  | 'changed-since-init'
  | 'write-failed'
  /**
   * --adopt or --force was given on an init that does not also carry --hook.
   * Both flags are about the hook alone -- replacing a gate's own, or
   * overwriting one somebody edited -- and with no --hook there is no hook
   * being written for either of them to act on.
   */
  | 'flag-requires-hook';

export interface InitConflict {
  path: string;
  reason: ConflictReason;
  guidance: string;
}

export interface InitAction {
  kind: 'write' | 'skip' | 'remove' | 'restore';
  path: string;
  detail: string;
}

export interface AdoptedHook {
  product: Product;
  content: string;
  /** Permission bits of the adopted hook, so revert restores them. */
  mode: number;
}

export interface InitResult {
  /** One-line notes printed after the actions, such as an external gate enabled from PATH. */
  notes?: string[];
  ok: boolean;
  dryRun: boolean;
  alreadyInstalled: boolean;
  actions: InitAction[];
  conflicts: InitConflict[];
  /** Absolute path of the hook file, empty when there is nothing to write. */
  hookPath: string;
  /**
   * Whether this run was asked to write a hook at all. False is the default:
   * a fresh `conductor init` writes only the policy file and the manifest,
   * and `--hook` opts into the pre-commit hook on top of that. Carried on the
   * result so the human renderer can say, at the end of a run that did not
   * ask for one, that no hook was written and how to add one -- rather than
   * a reader inferring it from an empty hookPath, which is also what a
   * refused run reports.
   */
  hookRequested: boolean;
  /**
   * True when --hook was given and the HOOK was refused, and nothing else
   * was (issue 206): the policy file and the manifest are planned and
   * written as on a run without --hook, `conflicts` says why the hook was
   * not, and `ok` stays false so the exit code stays a refusal. Absent on
   * every other result, and false once apply itself has refused or failed.
   */
  hookRefused?: boolean;
  /**
   * Set with hookRefused, and what the closing lines say: whether a hook that
   * is not blank is on disk already (it was not changed), and whether the
   * policy file parses, so that a run can read it.
   */
  hookRefusal?: { hookInPlace: boolean; policyParses: boolean };
  /**
   * Which hook manager owns this repository's pre-commit hook, as detected.
   * `husky` means hookPath is the TRACKED file rather than the generated
   * one git executes.
   */
  hookManager: HookManager;
  /**
   * What the hook at hookPath records as its runtime (issue 215), or why it
   * records none. Absent when no runtime was offered, or when the hook was
   * refused before its path was settled. `commandDirRefused` is present
   * only when the directory of the conductor command passed every other
   * check, the work tree one included, and the owner and mode rule refused
   * it only because `writable` (the directory itself or an ancestor) is
   * writable by a group or by others, with every entry owned by the user or
   * root (issue 247; commandDirRefusal). `owner` is 'root' when root owns
   * `writable`, so only root could change it; `commandDir` is then null.
   * `binRefused` is present only when the install's node_modules/.bin
   * passed every other check and the owner and mode rule refused it (issue
   * 255; recordedPathRefusal): `dir` is that directory, `writable` the
   * nearest refused entry, `cause` and `owner` why and whose; `bin` is then
   * null. `binUnreadable` is that directory instead when the owner and
   * mode of it or of a directory above it could not be read; `bin` is null
   * then too. A node or entry the rule refuses, or whose owner and mode
   * cannot be read, records nothing, and `reason` says which path, which
   * entry and why. `privateGid` is the Linux private group init proved, or
   * null (issue 269).
   */
  hookRuntime?:
    | ({
        recorded: true;
        commandDirRefused?: { dir: string; writable: string; owner: 'you' | 'root' };
        binRefused?: { dir: string } & RecordedPathRefusal;
        binUnreadable?: string;
      } & RecordedRuntime)
    | { recorded: false; reason: string };
  repoRoot: string;
  adoptedFrom: AdoptedHook | null;
  /** Contents to write, keyed by absolute path. Empty on a dry run's apply. */
  writes: Array<{
    path: string;
    content: string;
    executable: boolean;
    kind: 'hook' | 'policy';
  }>;
  /**
   * Files already on disk in exactly the right state, which the manifest is
   * nevertheless missing.
   *
   * Nothing is written for these: the bytes are correct already. They exist
   * because the manifest is what makes --revert honest, and a file init put
   * there but cannot prove it put there is one revert walks past. Recording
   * the content that is already on disk is what turns "I found this" into
   * "this is mine to remove".
   */
  records: Array<{ path: string; content: string; kind: 'hook' | 'policy' }>;
  /**
   * The .gitignore that GITIGNORE_LINE is appended to on apply, when the
   * manifest is not already ignored and appending is safe. Absent otherwise.
   * Never in the manifest: --revert does not touch .gitignore.
   */
  gitignoreAppend?: string;
}

export interface InitOptions {
  cwd: string;
  /** PATH used for gate detection. Injected so tests never depend on the machine. */
  pathValue: string;
  /** The platform the Windows warning is decided on; process.platform when absent. */
  platform?: NodeJS.Platform;
  dryRun?: boolean;
  /**
   * Opt into the pre-commit hook. Without it, init writes only the policy
   * file and the manifest: no hook is written or refused, and one on disk
   * only words the warnings.
   * Every CI-only adopter that does not want a local hook at all otherwise
   * gets one it never asked for, and a hook `.git/hooks` never carries to a
   * second clone anyway, so writing one by default is a promise init cannot
   * keep past the first checkout. Ignored by --revert, which always removes
   * whatever a previous --hook run wrote.
   */
  hook?: boolean;
  /** Replace a per-gate hook with the umbrella's. Never replaces a foreign one. */
  adopt?: boolean;
  /**
   * The node and the conductor entry point running this init (issue 215):
   * process.execPath and the script it was started with, passed by the CLI
   * and never read from the repository. Recorded into the hook only where
   * recordRuntime allows it. Absent, the hook finds conductor on PATH.
   */
  runtime?: { node: string; entry: string; command?: string };
  /**
   * Act on a file that has changed since init wrote it: on init, replace a
   * managed hook somebody has edited; on revert, remove one. Never touches a
   * foreign or gate-owned hook, which have their own routes.
   */
  force?: boolean;
}

/** The third pin of src/git.ts#PINNED_GIT_CONFIG, for the git calls init makes itself. */
const NO_REPOSITORY_IN_FILES: readonly string[] = ['-c', 'safe.bareRepository=explicit'];

function gitRaw(cwd: string, args: string[], env: NodeJS.ProcessEnv): string | null {
  try {
    return execFileSync('git', [...NO_REPOSITORY_IN_FILES, ...args], {
      cwd,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function gitOutput(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  return gitRaw(cwd, args, env)?.trim() ?? null;
}

/**
 * One path git prints on a line of its own, with only that line's newline
 * taken off: a directory name can begin or end with white space (issue 237).
 */
function gitPath(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  return gitRaw(cwd, args, env)?.replace(/\n$/, '') ?? null;
}

/**
 * The working-tree root, or null when cwd is not inside a repository.
 *
 * Asked of git rather than probed for a `.git` entry, so init works from a
 * subdirectory and gets a worktree or a submodule right, where `.git` is a
 * file rather than a directory.
 */
function repoRootOf(cwd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const planted = repositoryInFiles(cwd, env);
  if (planted !== null && !insideDotGit(planted)) {
    throw new Error(repositoryInFilesMessage(planted));
  }
  return gitPath(cwd, ['rev-parse', '--show-toplevel'], env);
}

/** Whether git tracks anything under .husky/ at the repository root. */
function trackedHuskyDirectory(cwd: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const listed = gitOutput(cwd, ['ls-files', '--full-name', '--', ':/.husky'], env);
  return listed !== null && listed.length > 0;
}

interface HooksDir {
  dir: string;
  /** True when a configured hooksPath points outside the repository. */
  outside: boolean;
  /**
   * True when git executes hooks out of the git directory's own `hooks/`,
   * which is where a repository with no `core.hooksPath` looks.
   *
   * Derived by COMPARING THE RESOLVED PATHS rather than by testing whether
   * `core.hooksPath` is set, because a repository may set it to exactly the
   * place git already looks. That is a no-op for every purpose here, and a
   * rule phrased as "nothing is configured" would answer differently for two
   * repositories git treats identically.
   */
  isDefault: boolean;
  /**
   * True when core.hooksPath is set at all, to any value. The one question
   * isDefault deliberately does not answer: the husky fresh-clone redirect
   * applies only when nothing is configured, because a core.hooksPath set to
   * .git/hooks by hand (exactly what the outside-repository guidance below
   * tells people to do) means git runs .git/hooks and husky has not taken over.
   */
  configured: boolean;
  /**
   * True in a linked worktree (`git worktree add`): its git directory is
   * not the common one, whose hooks are the ones git runs for every
   * worktree (issue 215).
   */
  linked: boolean;
}

/**
 * The hooks directory, asked of git and never worked out from the value of
 * core.hooksPath (issue 237): git expands `~/dir`, keeps white space at
 * either end of the value, and reads an empty value as set. Reading the
 * value here got each of those wrong, so --hook wrote where git does not
 * look and --revert guarded a directory that was not the hooks directory.
 *
 * git is asked for the pre-commit FILE, because `--git-path hooks` answers
 * `./` for an empty core.hooksPath while the file git looks for is
 * `/pre-commit`. No answer is an error, never a guess.
 */
function effectiveHooksDir(cwd: string, root: string, env: NodeJS.ProcessEnv = process.env): HooksDir {
  const configured = !gitConfigUnset(cwd, 'core.hooksPath', env);
  const hookFile = gitPath(cwd, ['rev-parse', '--git-path', 'hooks/pre-commit'], env);
  if (hookFile === null || path.basename(hookFile) !== 'pre-commit') {
    throw new Error('git did not say where its hooks directory is (git rev-parse --git-path hooks/pre-commit)');
  }

  // git prints a relative path against the directory it runs in, except
  // that a configured one is against the WORKING-TREE ROOT when git was
  // started outside the work tree (GIT_DIR with GIT_WORK_TREE): a commit
  // moves to the root first. The real directory, because root is one too.
  const realCwd = realOrResolved(cwd);
  const base = configured && !isWithin(root, realCwd) ? root : realCwd;
  const dir = directoryThroughLinks(base, hookFile.slice(0, -'pre-commit'.length));

  // A LINKED WORKTREE has a git directory of its own under the common one,
  // and git runs the common directory's hooks, never a hooks directory
  // under the worktree's own git directory.
  const gitDir = gitPath(cwd, ['rev-parse', '--git-dir'], env);
  const commonDir = gitPath(cwd, ['rev-parse', '--git-common-dir'], env);
  const linked =
    gitDir !== null &&
    commonDir !== null &&
    !samePath(path.resolve(cwd, gitDir), path.resolve(cwd, commonDir));

  if (!configured) {
    return { dir, outside: false, isDefault: true, configured, linked };
  }
  const defaultDir = path.join(path.resolve(cwd, commonDir ?? '.git'), 'hooks');
  return { dir, outside: !isWithin(root, dir), isDefault: samePath(dir, defaultDir), configured, linked };
}

/**
 * `target` against `base`, with every `..` in it taken as the file system
 * takes it: from where the directory before it really is. path.resolve
 * drops `link/..` as text, which names another directory when `link` is a
 * symbolic link. Where the part before the last `..` is not there, nothing
 * can be asked of the file system and the text is all there is.
 */
function directoryThroughLinks(base: string, target: string): string {
  const full = path.isAbsolute(target) ? target : `${base}/${target}`;
  const parts = full.split('/');
  const climb = parts.lastIndexOf('..') + 1;
  if (climb === 0) {
    return path.resolve(full);
  }
  try {
    return path.resolve(realpathSync.native(parts.slice(0, climb).join('/')), ...parts.slice(climb));
  } catch {
    return path.resolve(full);
  }
}

interface HookLocation {
  hooks: HooksDir;
  /** What git executes: pre-commit in the effective hooks directory. */
  executedHookPath: string;
  /** husky's directory, recognised from the hooks directory's shape alone. */
  huskyByShape: string | null;
  /** Where husky was declared, on a clone whose install has not run yet. */
  huskyDeclaredIn: string | null;
  /** husky's directory by either route, or null when this is not husky. */
  huskyDir: string | null;
  /** The hook file `init --hook` writes, and the only one revert restores to. */
  hookPath: string;
}

/**
 * Where `init --hook` writes the hook for this repository. The one place
 * that is decided: planInit writes there, and revertInit refuses any manifest
 * path inside the git directory other than this one, and restores adopted
 * content only here (a committed manifest names whatever path a commit put
 * in it, and a file under .git/hooks is code git runs).
 *
 * What git executes is pre-commit in the effective hooks directory. Under
 * husky that is a generated dispatcher rather than the hook anybody
 * maintains, so it decides the manager and then stops being the file init
 * writes.
 *
 * The redirect fires on husky's OWN generated directory, recognised by its
 * shape alone. The tracked hook is then that .husky directory's own
 * pre-commit, which is what husky's shim runs:
 * `s=$(dirname "$(dirname "$0")")/$n`. Never a computed parent of an
 * arbitrary hooks directory, never decided by the content of the file git
 * executes (on husky 8 that file IS the tracked hook), and never conditional
 * on husky's shim being present (a clean deletes it, and the repository is
 * still husky's).
 *
 * HUSKY ON A FRESH CLONE. core.hooksPath is set by husky's own install (its
 * prepare script), so a clone that has not run it yet looks native, and a
 * hook written to .git/hooks then goes dark the moment the install points git
 * at .husky/_. The declaration is the signal that exists before the install:
 * husky in package.json, or a tracked .husky/ directory. husky HAS a tracked
 * hook file, and that file is what both husky 8 and husky 9 end up running,
 * so init writes there and says the install still has to run, rather than
 * refusing. Only where git runs .git/hooks: a hooks directory somebody
 * configured is their decision, not a fresh clone.
 */
function hookLocationFor(cwd: string, root: string, env: NodeJS.ProcessEnv = process.env): HookLocation {
  const hooks = effectiveHooksDir(cwd, root, env);
  const executedHookPath = path.join(hooks.dir, 'pre-commit');
  const huskyByShape = huskyDirectoryFor(hooks.dir);
  let huskyDeclaredIn: string | null = null;
  let huskyDir = huskyByShape;
  if (huskyByShape === null && !hooks.configured) {
    huskyDeclaredIn = declaredHusky(root) ?? (trackedHuskyDirectory(cwd, env) ? 'a tracked .husky/ directory' : null);
    if (huskyDeclaredIn !== null) {
      huskyDir = path.join(root, '.husky');
    }
  }
  const hookPath = huskyDir === null ? executedHookPath : path.join(huskyDir, 'pre-commit');
  return { hooks, executedHookPath, huskyByShape, huskyDeclaredIn, huskyDir, hookPath };
}

/** A hook the manifest at `root` says init wrote, still there and still carrying conductor's marker. */
function recordedHooks(root: string): string[] {
  return (readManifest(root)?.files ?? [])
    .filter((file) => file.kind === 'hook' && typeof file.path === 'string')
    .map((file) => path.resolve(root, file.path))
    .filter(
      (hook) =>
        path.basename(hook) === 'pre-commit' &&
        manifestPathInsideRepo(root, hook) &&
        readIfExists(hook)?.includes(MANAGED_HOOK_MARKER) === true
    );
}

/** `conductor run` on a line of a hook that is not a comment: merged in by hand, as init's own guidance says to. */
const RUNS_CONDUCTOR = /^(?!\s*#).*\bconductor run\b/m;

/** Whether git would run this hook file: the question git asks, access(2) with X_OK. Always true on Windows, which has no such bit. */
function gitCanExecute(file: string): boolean {
  try {
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * How to make git look for its hooks in `dir`, from the place the
 * core.hooksPath in use is set, with no full stop. A command is printed only
 * where running it changes the value git uses: the repository's own config
 * outranks the system and global files, and is outranked by a worktree's
 * config, by a file it includes after its own value and by the environment;
 * and git config refuses to change a key one file sets twice. Everywhere
 * else the place is named. `move` when the hook is not in `dir` yet, so
 * init has to run after it.
 */
function pointGitAt(root: string, commonDir: string, dir: string, move: boolean, env: NodeJS.ProcessEnv): string {
  const printable = dir === escapedPath(dir);
  const target = printable ? displayWord(dir) : 'the directory that hook is in';
  const next = move ? ', then run "conductor init --hook"' : ' to make git run it';
  const command = (flag: string, place: string): string => {
    if (!printable) {
      return `Set core.hooksPath for this ${place} to ${target} (its name is not printed as a command here)${next}`;
    }
    const after = move ? ', then "conductor init --hook" to write the hook there' : ` to make git run it in this ${place}`;
    return `Run "git config ${flag}core.hooksPath ${target}"${after}`;
  };

  const entries = hooksPathEntries(root, env);
  const used = entries[entries.length - 1];
  if (used?.scope === 'command') {
    return (
      'core.hooksPath is set in the environment (GIT_CONFIG_COUNT or "git -c"), which outranks every git config ' +
      `file: remove it there${next}`
    );
  }
  if (used?.scope === 'system' || used?.scope === 'global') {
    return command('', 'repository');
  }
  if (used === undefined || !used.origin.startsWith('file:')) {
    return (
      `Set core.hooksPath to ${target} for this repository ("git config --show-origin --get-all core.hooksPath" ` +
      `says where it is set now)${next}`
    );
  }
  const file = originFile(root, used.origin);
  if (entries.filter((entry) => entry.origin === used.origin).length === 1) {
    if (used.scope === 'local' && file === realOrResolved(path.join(commonDir, 'config'))) {
      return command('', 'repository');
    }
    const ofWorktree = gitPath(root, ['rev-parse', '--git-path', 'config.worktree'], env);
    if (used.scope === 'worktree' && ofWorktree !== null && file === realOrResolved(path.resolve(root, ofWorktree))) {
      return command('--worktree ', 'worktree');
    }
  }
  return (
    `core.hooksPath is set in ${printedPath(file)}, where "git config" run here does not change it: ` +
    `set it to ${target} there${next}`
  );
}

/**
 * One sentence saying that the hook init wrote is on disk but git does not
 * run it (issue 203), with what to do, or null. Either git runs its
 * pre-commit hook from somewhere else, which core.hooksPath set after init,
 * often globally by another tool, does; or the hook is where git looks and
 * is not executable, so git skips it. Neither fails a commit. Words only: it
 * never edits git config or a file.
 *
 * Null whenever the claim is not certain: no manifest records a hook, git
 * does not answer, anything throws, or the file git runs is a recorded hook
 * or itself runs conductor. Compared as real paths of the FILE git named, so
 * `missing/../dir`, which init resolves to `dir`, is inactive as it is for
 * git. Under husky 9 git's file is a dispatcher, and the tracked hook it
 * runs is what is compared.
 *
 * On the commit path, so one git call, and none at all when there is no
 * recorded hook. A linked worktree has no manifest of its own for the hook
 * every worktree runs, so there the main checkout's is read, for a hook in
 * the common hooks directory only.
 *
 * The fix never tells anybody to point git at a directory in the working
 * tree, not even the one `nope/../tools` resolves to: the manifest can come
 * from a commit, and so can a file in that directory. For the same reason a
 * file outside the git directory is to be read before it is made
 * executable, and every path in a sentence goes through printedPath.
 */
export function inactiveHookNotice(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    const own = recordedHooks(root);
    const linked = lstatSync(path.join(root, '.git')).isFile();
    if (own.length === 0 && !linked) {
      return null;
    }
    const answer = gitRaw(root, ['rev-parse', '--git-common-dir', '--git-path', 'hooks/pre-commit'], env)?.split('\n');
    if (answer?.length !== 3) {
      return null;
    }
    const [common, gitFile] = answer as [string, string, string];
    const commonDir = path.resolve(root, common);
    const defaultDir = path.join(commonDir, 'hooks');
    const shared =
      linked && path.basename(commonDir) === '.git'
        ? recordedHooks(path.dirname(commonDir)).filter((hook) => samePath(path.dirname(hook), defaultDir))
        : [];
    const recorded = [...own, ...shared];
    const hook = recorded[0];
    if (hook === undefined || path.basename(gitFile) !== 'pre-commit') {
      return null;
    }

    // Not path.join, which would drop `missing/..` as text.
    const executed = path.isAbsolute(gitFile) ? gitFile : `${root}/${gitFile}`;
    const fromRoot = (file: string): string =>
      printedPath(isWithin(root, file) ? path.relative(root, file).split(path.sep).join('/') : file);
    const opening = (file: string): string =>
      `the pre-commit hook conductor init wrote, ${fromRoot(file)}, is installed but inactive: `;
    if (existsSync(executed)) {
      const real = realpathSync.native(executed);
      const huskyDir = huskyDirectoryFor(path.dirname(real));
      const runs = huskyDir === null ? real : path.join(huskyDir, 'pre-commit');
      const text = readIfExists(runs) ?? '';
      const ours = recorded.some((file) => samePath(file, runs)) || text.includes(MANAGED_HOOK_MARKER);
      if (ours || RUNS_CONDUCTOR.test(text)) {
        // The mode of the file git itself starts: husky 9 runs the tracked
        // hook with sh, whatever that one's mode is.
        if (gitCanExecute(executed)) {
          return null;
        }
        if (ours) {
          const why =
            huskyDir === null
              ? 'it is not executable, so git skips it and a commit does not run it. '
              : `husky runs it from ${fromRoot(real)}, which is not executable, so git skips that file and a commit ` +
                'does not run the hook. ';
          const chmod = real === escapedPath(real) ? `run "chmod +x ${displayWord(real)}"` : 'make that file executable';
          const fix =
            isWithin(realOrResolved(commonDir), real)
              ? `${chmod.charAt(0).toUpperCase()}${chmod.slice(1)}`
              : `A commit may have brought that file, so read it first, then ${chmod}`;
          return `${opening(runs)}${why}${fix} to make git run it.`;
        }
      }
    }

    // Inactive. What follows only words it, so it may ask git more.
    const location = hookLocationFor(root, root, env);
    const inDefaultDir = samePath(path.dirname(hook), defaultDir);
    const isWhereInitWrites = samePath(location.hookPath, hook);
    // `missing/../dir`: init would write to `dir`, and git would not look there.
    const climb = executed.lastIndexOf('/../');
    const leadsNowhere = climb !== -1 && !existsSync(executed.slice(0, climb + '/..'.length));
    const reinstall = '"conductor init --hook" to write the hook where git looks now.';
    let where = printedPath(gitFile.slice(0, -'/pre-commit'.length) || '/');
    if (location.hooks.configured) {
      where += ' (core.hooksPath)';
    }
    if (isWhereInitWrites && location.huskyDir === null) {
      where += ', a path that does not lead there';
    }
    let fix: string;
    if (isWhereInitWrites && location.huskyDir !== null) {
      fix = inactiveHuskyFix(declaredHuskyVersion(root));
    } else if (shared.includes(hook)) {
      fix = `${pointGitAt(root, commonDir, path.dirname(hook), false, env)}.`;
    } else if (inDefaultDir && location.huskyDir === null) {
      fix = pointGitAt(root, commonDir, '.git/hooks', false, env);
      // Re-running init is refused outside the repository, and writes where
      // git does not look for a path that leads nowhere.
      fix += location.hooks.outside || leadsNowhere ? '.' : `, or ${fix.startsWith('Run ') ? '' : 'run '}${reinstall}`;
    } else if (!isWhereInitWrites && !location.hooks.outside && !leadsNowhere) {
      fix = `Run ${reinstall}`;
    } else if (linked) {
      // .git is a file here, so there is no .git/hooks to name.
      fix =
        'Unset core.hooksPath where it is set ("git config --show-origin --get-all core.hooksPath" says where), ' +
        'then run "conductor init --hook".';
    } else {
      fix = `${pointGitAt(root, commonDir, '.git/hooks', true, env)}.`;
    }
    return `${opening(hook)}git looks for its pre-commit hook in ${where}, so a commit does not run it. ${fix}`;
  } catch {
    return null;
  }
}

/** `result` with the notice above among its notes, unless this run's own hook write already answers it. */
function withInactiveHookNote(result: InitResult): InitResult {
  // A dry run has not written the hook it plans, and under husky the write's
  // own line already says when the install still has to run.
  const plansHook = result.writes.some((write) => write.kind === 'hook');
  if (plansHook && (result.dryRun || result.hookManager === 'husky')) {
    return result;
  }
  const notice = inactiveHookNotice(result.repoRoot);
  return notice === null ? result : { ...result, notes: [...(result.notes ?? []), `Note: ${notice}`] };
}

/**
 * Whether two paths name the same directory.
 *
 * Through `realpath`, not string comparison, because the two sides arrive by
 * different routes: the default is built from the working directory the
 * caller passed in, and a configured `core.hooksPath` resolves against the
 * root git reported, which git has already resolved. On macOS the system
 * temporary directory is a symlink, so those two spell the same directory
 * two ways and a string compare answers "different" for a repository git
 * treats as one place. Falls back to the resolved strings when a path does
 * not exist yet, which is the ordinary case for a hooks directory init is
 * about to create.
 */
function samePath(left: string, right: string): boolean {
  const real = (candidate: string): string => {
    try {
      return realpathSync.native(candidate);
    } catch {
      return path.resolve(candidate);
    }
  };
  return real(left) === real(right);
}

/** A path resolved through any symlinks that exist, as samePath does. */
function realOrResolved(candidate: string): string {
  try {
    return realpathSync.native(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

/**
 * A file's real path; when the file is missing, its parent's real path and
 * its name; when that is missing too, the resolved path.
 */
function realFileOrResolved(candidate: string): string {
  try {
    return realpathSync.native(candidate);
  } catch {
    try {
      return path.join(realpathSync.native(path.dirname(candidate)), path.basename(candidate));
    } catch {
      return path.resolve(candidate);
    }
  }
}

/**
 * Whether `candidate` is `parent` or under it. A real parent segment, not a
 * string prefix: an entry whose name merely starts with two dots
 * (`..cache`) is inside, not outside.
 */
function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** Owner, group and mode of one directory, as statSync gives them. */
export interface DirectoryStat {
  uid: number;
  gid: number;
  mode: number;
}

/**
 * Whether a command directory (issue 229) may be recorded for the hook to
 * put on PATH: nobody but root or, on macOS, an admin (who can already
 * become root) can add a file to it or swap it for another directory.
 * `chain` is the stat of the directory itself first, then of every
 * ancestor up to the file system root; an empty chain is refused.
 *
 * The directory itself:
 *  - is owned by the current user or by root;
 *  - is never world-writable, sticky or not, so /tmp never passes;
 *  - is group-writable only when its group lets nobody else in: on darwin
 *    gid 0 (wheel) or gid 80 (admin), whose members can already become
 *    root, the layout Homebrew documents for its bin directory; on linux
 *    only `who.privateGid` (issue 247), the user's private group as
 *    privateGroupFromGetent proved it at init, which is how a group-writable
 *    npm prefix made under umask 002 on Ubuntu is recorded. Everywhere
 *    else group write is refused, gid 0 on linux included (even as
 *    privateGid), and so is any other group, the user's own primary gid
 *    included when it was not proved private.
 *
 * Every ancestor, because whoever can write an ancestor can rename the
 * directory below it away and put another in its place, while the recorded
 * node and entry, which may sit elsewhere, stay intact:
 *  - is owned by the current user or by root;
 *  - is writable by others only under the same group rule, or when it has
 *    the sticky bit, which stops anyone but an entry's owner (or root) from
 *    renaming or removing that entry: so /tmp is fine as an ancestor.
 *
 * Checked in full once, at init. At every commit the hook checks a part of
 * it again (issue 242, renderHook): no prefix a symbolic link, owned by
 * someone other than the user or root, or world-writable without the
 * sticky bit, and group write by a group that admits other accounts
 * (issue 269). Do not install into a shared temporary directory.
 *
 * Where there is no uid (Windows) the owner tests are skipped. A directory
 * there is not expected to be recorded at all: Node (libuv) reports a
 * directory's mode with write for owner, group and other unless it carries
 * the read-only attribute, so the drive root, and any ancestor without that
 * attribute, reads as world-writable without the sticky bit and is refused.
 * Not verified on Windows.
 */
export function commandDirTrusted(chain: readonly DirectoryStat[], who: CommandDirViewer): boolean {
  return chain.length > 0 && untrustedEntries(chain, who).length === 0;
}

/**
 * Who judges a command directory: the current uid (undefined where there
 * is none), the platform, and on linux the gid proved to be the user's
 * private group (privateGroupGid), undefined when it was not proved or not
 * asked for.
 */
export interface CommandDirViewer {
  uid: number | undefined;
  platform: NodeJS.Platform;
  privateGid?: number | undefined;
}

/**
 * Every entry of `chain` commandDirTrusted refuses, nearest first, by
 * index, with what refused it: its owner, write for others (world), or
 * write for a group that is not admitted (group). The sticky bit excuses
 * write by others only on an entry past index `strictThrough`: the entries
 * up to it are the path itself and, for the node, the directory the hook
 * puts on PATH, where the sticky bit stops a file being replaced but not a
 * new one being added (issue 255).
 */
function untrustedEntries(
  chain: readonly DirectoryStat[],
  who: CommandDirViewer,
  strictThrough = 0
): Array<{ index: number; cause: 'owner' | 'world' | 'group' }> {
  const refused: Array<{ index: number; cause: 'owner' | 'world' | 'group' }> = [];
  for (const [index, stat] of chain.entries()) {
    if (who.uid !== undefined && stat.uid !== who.uid && stat.uid !== 0) {
      refused.push({ index, cause: 'owner' });
    } else if (index > strictThrough && (stat.mode & 0o1000) !== 0) {
      continue;
    } else if ((stat.mode & 0o002) !== 0) {
      refused.push({ index, cause: 'world' });
    } else if ((stat.mode & 0o020) !== 0 && !groupAdmitsNobodyElse(stat.gid, who)) {
      refused.push({ index, cause: 'group' });
    }
  }
  return refused;
}

function groupAdmitsNobodyElse(gid: number, who: CommandDirViewer): boolean {
  if (who.platform === 'darwin') {
    return gid === 0 || gid === 80;
  }
  return who.platform === 'linux' && gid !== 0 && who.privateGid !== undefined && gid === who.privateGid;
}

/**
 * Whether proving a private group could change the verdict on `chain`
 * (issue 247): only on linux, only when every entry refused without one is
 * refused for group write alone, and only when every one of those entries
 * has `candidateGid` as its group, the user's primary gid, not 0, which is
 * the only gid a proof could admit. Owner and world write refusals stand
 * whatever the group, and a sticky ancestor passes whatever its group.
 */
export function privateGroupCouldHelp(
  chain: readonly DirectoryStat[],
  who: CommandDirViewer,
  candidateGid: number | undefined,
  strictThrough = 0
): boolean {
  if (who.platform !== 'linux' || candidateGid === undefined || candidateGid === 0) {
    return false;
  }
  const refused = untrustedEntries(chain, { uid: who.uid, platform: who.platform }, strictThrough);
  return (
    refused.length > 0 &&
    refused.every((entry) => entry.cause === 'group' && (chain[entry.index] as DirectoryStat).gid === candidateGid)
  );
}

/**
 * The primary gid of the user database entry for `uid`, on linux only;
 * undefined elsewhere, when there is no uid, or when the entry cannot be
 * read or names another uid.
 */
function primaryGid(uid: number | undefined): number | undefined {
  if (process.platform !== 'linux' || uid === undefined) {
    return undefined;
  }
  try {
    const user = os.userInfo();
    return user.uid === uid ? user.gid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the owner and mode rule refused `dir`, when the reason is write for a
 * group or for others and nothing else (issue 247); null when it was not
 * refused, when any entry is owned by somebody other than the user or root
 * (no change of mode would get it recorded), or where there is no uid.
 * `chain` is directoryChain(dir), judged as commandDirTrusted judges it.
 * `writable` is the nearest refused entry, as a path. When any refused
 * entry is owned by root rather than the user, it is the nearest of those
 * and `owner` is 'root', since only root could change it; otherwise every
 * refused entry is the user's own and `owner` is 'you'. Only one entry is
 * named, so after it is fixed a second run may name another.
 */
export function commandDirRefusal(
  dir: string,
  chain: readonly DirectoryStat[],
  who: CommandDirViewer
): { writable: string; owner: 'you' | 'root' } | null {
  if (who.uid === undefined || chain.length === 0) {
    return null;
  }
  const refused = untrustedEntries(chain, who);
  if (refused.length === 0 || refused.some((entry) => entry.cause === 'owner')) {
    return null;
  }
  const rootOwned = refused.find((entry) => (chain[entry.index] as DirectoryStat).uid !== who.uid);
  const named = rootOwned ?? (refused[0] as { index: number });
  let writable = dir;
  for (let up = 0; up < named.index; up += 1) {
    writable = path.dirname(writable);
  }
  return { writable, owner: rootOwned === undefined ? 'you' : 'root' };
}

/**
 * Why the owner and mode rule refuses to record `target`, the node, the
 * entry or the install's node_modules/.bin (issue 255), or null when it
 * passes. The rule is commandDirTrusted's, on `chain`: the stat of `target`
 * itself first (a file for the node and the entry), then of every
 * directory above it up to the root. So every entry is owned by the user or
 * root; the entries up to index `strictThrough` (`target` itself, and for
 * the node 1, its own directory, which the hook puts on PATH) are never
 * world-writable, sticky bit or not; a directory above them is
 * world-writable only with the sticky bit; and group write is accepted
 * only for a group that admits nobody else (gid 0 or 80 on darwin, the
 * proved private group on linux). That is the hook's check at every commit
 * (renderHook), which also refuses a world-writable directory it puts on
 * PATH whatever its sticky bit, plus group write, which the hook does not
 * test (issue 247), so a path recorded under it is one the hook accepts at
 * the next commit, all else equal.
 *
 * Names the nearest refused entry, as a path: `cause` is what refused it
 * (another owner, write for everyone, write for a group not admitted) and
 * `owner` who owns it ('other' for a user other than the current one and
 * root, and wherever there is no uid). Only one entry is named, so after
 * it is fixed a second run may name another.
 */
export function recordedPathRefusal(
  target: string,
  chain: readonly [DirectoryStat, ...DirectoryStat[]],
  who: CommandDirViewer,
  strictThrough = 0
): RecordedPathRefusal | null {
  const nearest = untrustedEntries(chain, who, strictThrough)[0];
  if (nearest === undefined) {
    return null;
  }
  let writable = target;
  for (let up = 0; up < nearest.index; up += 1) {
    writable = path.dirname(writable);
  }
  const owned = (chain[nearest.index] as DirectoryStat).uid;
  const owner = who.uid !== undefined && owned === who.uid ? 'you' : owned === 0 ? 'root' : 'other';
  return { writable, cause: nearest.cause, owner };
}

/**
 * recordedPathRefusal on `real` as the file system has it: the stat of
 * `real`, then of every directory above it, read with `stat`. 'unknown'
 * when any of them cannot be read, which callers treat as a refusal.
 * `viewerFor` picks who judges the chain (recordRuntime looks the private
 * group up there, only when it could change the verdict).
 */
export function recordedPathVerdict(
  real: string,
  strictThrough: number,
  viewerFor: (chain: readonly DirectoryStat[], strictThrough: number) => CommandDirViewer,
  stat: (candidate: string) => DirectoryStat = statSync
): RecordedPathRefusal | 'unknown' | null {
  let chain: [DirectoryStat, ...DirectoryStat[]];
  try {
    const own = stat(real);
    chain = [{ uid: own.uid, gid: own.gid, mode: own.mode }];
    for (let current = real; path.dirname(current) !== current; ) {
      current = path.dirname(current);
      const { uid, gid, mode } = stat(current);
      chain.push({ uid, gid, mode });
    }
  } catch {
    return 'unknown';
  }
  return recordedPathRefusal(real, chain, viewerFor(chain, strictThrough), strictThrough);
}

/** What recordedPathRefusal names: the entry, why, and who owns it. */
export interface RecordedPathRefusal {
  writable: string;
  cause: 'owner' | 'world' | 'group';
  owner: 'you' | 'root' | 'other';
}

/**
 * One clause saying why `real`, the recorded `label` (as "the node running
 * init"), is not recorded, and what to do (issue 255): for the reason line
 * of an unrecorded runtime and for the line about an unrecorded install.
 * `noun` is what to install elsewhere when the entry is not the user's to
 * change.
 */
function recordedPathRefusalText(label: string, real: string, refusal: RecordedPathRefusal, noun: string): string {
  const { writable, cause, owner } = refusal;
  const same = writable === real;
  const what =
    cause === 'owner'
      ? 'owned by a user other than you or root'
      : cause === 'world'
        ? 'writable by everyone'
        : 'writable by a group other accounts may belong to';
  const where = same ? `${label}, ${real}, is ${what}` : `${label}, ${real}, is under ${writable}, which is ${what}`;
  const fix =
    cause !== 'owner' && owner === 'you'
      ? `remove group and other write from it (chmod go-w ${displayWord(writable)}) and re-run "conductor init --hook" ` +
        '(a second run may name another directory, and do not change a directory that is shared on purpose)'
      : `${cause === 'owner' ? 'that is not yours to change' : `only ${owner === 'root' ? 'root' : 'its owner'} can change that`}, so to have it recorded, run "conductor init --hook" with a ${noun} installed where only you or root can write`;
  return `${where}, so another account could change what the hook runs; ${fix}`;
}

/**
 * The user's private group, read from getent output (issue 247): the gid
 * when every one of these holds, otherwise undefined.
 *  - `user.gid` is the user's primary gid, not 0, `user.uid` is a uid, and
 *    `user.username` is a plain name (no colon, comma, or whitespace);
 *  - no output holds a carriage return, and each is at least one line;
 *  - `groupByGid` (`getent group <gid>`) is exactly one well-formed line
 *    whose gid is that gid, whose name is the username, whose password
 *    field is `x`, `*`, `!` or empty (a visible hash would let anyone who
 *    knows the password join with newgrp), and whose member list is empty
 *    or only the username (a trailing or doubled comma is refused);
 *  - `groups` (`getent group`) is all well-formed lines, and exactly one of
 *    them has that gid, on the same terms, so no second group name shares
 *    the gid and admits somebody else;
 *  - `passwd` (`getent passwd`) is all well-formed lines, and exactly one
 *    of them has that gid as its primary group: the user's own account,
 *    with that name and that uid. Any other line with that primary gid
 *    refuses, whatever its name or uid, a second line for the same account
 *    included.
 * A directory service that does not enumerate, or enumerates only in part
 * and still exits 0, can hold another account or member that these do not
 * list; that is not detected.
 */
export function privateGroupFromGetent(
  user: { uid: number; gid: number; username: string },
  output: { groupByGid: string; groups: string; passwd: string }
): number | undefined {
  const { uid, gid, username } = user;
  if (
    !Number.isSafeInteger(gid) ||
    gid <= 0 ||
    !Number.isSafeInteger(uid) ||
    uid < 0 ||
    !/^[^\s:,]+$/.test(username)
  ) {
    return undefined;
  }
  const lines = (text: string): string[] | undefined => {
    if (text.includes('\r')) {
      return undefined;
    }
    const body = text.endsWith('\n') ? text.slice(0, -1) : text;
    return body === '' ? undefined : body.split('\n');
  };
  const isNumber = (field: string | undefined, value: number): boolean =>
    field !== undefined && /^\d+$/.test(field) && Number(field) === value;
  const groupIsPrivate = (fields: string[]): boolean =>
    fields[0] === username &&
    ['x', '*', '!', ''].includes(fields[1] ?? '?') &&
    (fields[3] === '' || (fields[3] ?? '').split(',').every((member) => member === username));
  const groupFields = (line: string): string[] | undefined => {
    const fields = line.split(':');
    return fields.length === 4 && fields[0] !== '' && /^\d+$/.test(fields[2] ?? '') ? fields : undefined;
  };

  const byGid = lines(output.groupByGid);
  if (byGid === undefined || byGid.length !== 1) {
    return undefined;
  }
  const own = groupFields(byGid[0] as string);
  if (own === undefined || !isNumber(own[2], gid) || !groupIsPrivate(own)) {
    return undefined;
  }

  const allGroups = lines(output.groups);
  if (allGroups === undefined) {
    return undefined;
  }
  let sharing = 0;
  for (const line of allGroups) {
    const fields = groupFields(line);
    if (fields === undefined) {
      return undefined;
    }
    if (isNumber(fields[2], gid)) {
      if (!groupIsPrivate(fields)) {
        return undefined;
      }
      sharing += 1;
    }
  }
  if (sharing !== 1) {
    return undefined;
  }

  const accounts = lines(output.passwd);
  if (accounts === undefined) {
    return undefined;
  }
  let withGid = 0;
  for (const line of accounts) {
    const fields = line.split(':');
    if (fields.length !== 7 || fields[0] === '' || !/^\d+$/.test(fields[2] ?? '') || !/^\d+$/.test(fields[3] ?? '')) {
      return undefined;
    }
    if (isNumber(fields[3], gid)) {
      if (fields[0] !== username || !isNumber(fields[2], uid)) {
        return undefined;
      }
      withGid += 1;
    }
  }
  return withGid === 1 ? gid : undefined;
}

/**
 * The current user's private group on linux (issue 247), proved by
 * privateGroupFromGetent from three getent calls, or undefined: on any
 * other platform, when the user database does not name `uid`, when getent
 * is not at /usr/bin/getent or /bin/getent, and on any spawn error,
 * non-zero exit, signal, timeout or output past its bound. getent runs
 * with no shell, fixed arguments, and an environment of LC_ALL=C alone.
 */
function privateGroupGid(uid: number | undefined): number | undefined {
  if (process.platform !== 'linux' || uid === undefined) {
    return undefined;
  }
  let user: { uid: number; gid: number; username: string };
  try {
    user = os.userInfo();
  } catch {
    return undefined;
  }
  if (user.uid !== uid) {
    return undefined;
  }
  const getent = ['/usr/bin/getent', '/bin/getent'].find((candidate) => existsSync(candidate));
  if (getent === undefined) {
    return undefined;
  }
  const run = (args: string[], maxBuffer: number): string | undefined => {
    const probe = spawnSync(getent, args, {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
      maxBuffer,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    return probe.error === undefined && probe.status === 0 && probe.signal === null ? probe.stdout : undefined;
  };
  const groupByGid = run(['group', String(user.gid)], 64 * 1024);
  const groups = groupByGid === undefined ? undefined : run(['group'], 8 * 1024 * 1024);
  const passwd = groups === undefined ? undefined : run(['passwd'], 8 * 1024 * 1024);
  if (groupByGid === undefined || groups === undefined || passwd === undefined) {
    return undefined;
  }
  return privateGroupFromGetent(user, { groupByGid, groups, passwd });
}

/**
 * Whether `dir` is inside any git working tree (issue 229): 'inside',
 * 'outside' only when git says it is not a repository, and 'unknown' for
 * anything else (git missing, a git directory rather than a working tree, a
 * repository git refuses to read, a broken .git file met on the way up),
 * which callers treat as inside. git
 * discovers the repository from `dir` itself: the variables that would
 * point it elsewhere or stop the search early are removed, and the locale
 * is C so the "not a git repository" message can be read.
 */
function workTreeAt(dir: string): 'inside' | 'outside' | 'unknown' {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CEILING_DIRECTORIES', 'LANGUAGE']) {
    delete env[name];
  }
  const probe = spawnSync('git', [...NO_REPOSITORY_IN_FILES, '-C', dir, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (probe.error !== undefined) {
    return 'unknown';
  }
  if (probe.status === 0) {
    return probe.stdout.trim() === 'true' ? 'inside' : 'unknown';
  }
  // Only git's own "searched every parent and found nothing". A bare "not a
  // git repository: <gitdir>" is a broken .git file met during the search,
  // where git stops before any working tree further up, so it says nothing
  // about being outside one.
  // The whole of stderr, anchored at both ends: git quotes the gitdir path
  // in the other message, and a path can contain this very phrase, on a line
  // of its own too, since a gitdir path can hold a newline. The name at the
  // end is .git, as the variables that would change it are removed above.
  return /^fatal: not a git repository \(or any of the parent directories\): \.git\n?$/.test(probe.stderr)
    ? 'outside'
    : 'unknown';
}

/** The stat of `dir` and of each of its ancestors, up to the root. */
function directoryChain(dir: string): DirectoryStat[] {
  const chain: DirectoryStat[] = [];
  for (let current = dir; ; current = path.dirname(current)) {
    const { uid, gid, mode } = statSync(current);
    chain.push({ uid, gid, mode });
    if (path.dirname(current) === current) {
      return chain;
    }
  }
}

/**
 * A path resolved through every symbolic link on it, including a hook file
 * or hooks directory that is itself a link. A part that does not exist yet
 * is joined onto its resolved parent; a dangling link anywhere is null,
 * because a write through it would land wherever the link points.
 */
function resolveThroughLinks(candidate: string): string | null {
  try {
    lstatSync(candidate);
  } catch {
    const parent = path.dirname(candidate);
    if (parent === candidate) {
      return candidate;
    }
    const resolved = resolveThroughLinks(parent);
    return resolved === null ? null : path.join(resolved, path.basename(candidate));
  }
  try {
    return realpathSync.native(candidate);
  } catch {
    return null;
  }
}

/**
 * Whether the runtime that ran init may be recorded into the hook at
 * `hookPath`, and what is recorded (issue 215). Three rules:
 *
 *  1. ONLY INTO A FILE GIT NEVER TRACKS. The paths are this machine's, so
 *     the hook file, resolved through every symbolic link on its way (a
 *     linked hooks directory, a linked hook file), has to sit under the git
 *     common directory. husky's tracked hook, a core.hooksPath in the
 *     working tree, or .git/hooks linked into the working tree would carry
 *     one machine's paths into a file that can be committed, so those
 *     hooks record nothing.
 *  2. NOTHING THE REPOSITORY'S OWN FILES COULD DECIDE. The paths come from
 *     the running process, never from a file in the repository. Each is
 *     resolved through its links and the RESOLVED path is both the one
 *     checked and the one recorded, so a tracked symbolic link cannot point
 *     the hook somewhere else on another branch. A resolved path inside the
 *     working tree is recorded only under node_modules, the install the hook
 *     already searches; any other file there a checkout could change.
 *  3. ONLY A PATH THAT IS THERE, given as an absolute path with no control
 *     character, quoted as one shell word by renderHook.
 *  4. ONLY A PATH NO OTHER ACCOUNT CAN CHANGE (issue 255): the node, the
 *     entry and the install pass recordedPathRefusal, the owner and mode
 *     rule of the command directory, on the path and every directory above
 *     it, with the node's own directory judged as the path itself is,
 *     since the hook puts it on PATH. It is the hook's per-commit check plus group write, so a path
 *     recorded is one the hook accepts at the next commit, all else equal,
 *     and a path the hook would refuse is not recorded at all. A node or an
 *     entry it refuses records nothing, and the hook finds conductor on
 *     PATH, as it would at commit; an install it refuses is left out alone.
 */
function recordRuntime(
  cwd: string,
  root: string,
  hookPath: string,
  runtime: { node: string; entry: string; command?: string }
): NonNullable<InitResult['hookRuntime']> {
  const commonDir = gitPath(cwd, ['rev-parse', '--git-common-dir']);
  const gitDir = realOrResolved(path.resolve(cwd, commonDir ?? '.git'));
  const resolvedHook = resolveThroughLinks(hookPath);
  if (resolvedHook === null || !isWithin(gitDir, resolvedHook)) {
    return {
      recorded: false,
      reason:
        `${path.relative(root, hookPath).split(path.sep).join('/')} is not a file under the git directory ` +
        '(it is in the working tree, or reached through a symbolic link that leaves the git directory), ' +
        'where it could be committed, so no path from this machine is written into it',
    };
  }
  const realRoot = realOrResolved(root);
  const relHook = path.relative(root, hookPath).split(path.sep).join('/');
  // Under the git directory is not "never tracked" when that directory is
  // itself in the working tree under another name (a bare repository used
  // through GIT_DIR, as dotfiles setups do): git refuses to track a path
  // only when it has a .git segment.
  if (isWithin(realRoot, resolvedHook) && !path.relative(realRoot, resolvedHook).split(path.sep).includes('.git')) {
    return {
      recorded: false,
      reason:
        `${relHook} is under a git directory that sits in the working tree under a name other than .git, ` +
        'where git can track it, so no path from this machine is written into it',
    };
  }
  // A hard link is invisible to every path check, and the write goes into
  // the existing file, so its other name, perhaps a tracked file, would get
  // this machine's paths too.
  let links = 1;
  try {
    links = lstatSync(resolvedHook).nlink;
  } catch {
    links = 1;
  }
  if (links > 1) {
    return {
      recorded: false,
      reason:
        `${relHook} is a hard link with ${links} names, and writing it changes every one of them, ` +
        'which may include a tracked file, so no path from this machine is written into it',
    };
  }
  const allowed = (real: string): boolean =>
    !isWithin(realRoot, real) || isWithin(path.join(realRoot, 'node_modules'), real);
  // eslint-disable-next-line no-control-regex
  const controlCharacter = /[\u0000-\u001f\u007f]/;
  // Issue 255: the owner and mode rule on the node, the entry and the
  // install, as recordedPathRefusal states it, with the private group looked
  // up only when it could change the verdict and at most once per run. Not
  // applied on Windows, where the hook skips its own check and Node reports
  // modes that are not the file system's (see commandDirTrusted). A stat
  // that fails is a refusal, of the whole runtime for the node or the entry
  // and of the install alone for it.
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  // Looked up at most once per run, by whichever of the three uses below
  // comes first: each lookup is three getent calls, on a directory service
  // that can be slow.
  let privateGid: { value: number | undefined } | undefined;
  const lookedUpPrivateGid = (): number | undefined => {
    privateGid ??= { value: privateGroupGid(uid) };
    return privateGid.value;
  };
  const viewerFor = (chain: readonly DirectoryStat[], strictThrough: number): CommandDirViewer => {
    const plain: CommandDirViewer = { uid, platform: process.platform };
    if (!privateGroupCouldHelp(chain, plain, primaryGid(uid), strictThrough)) {
      return plain;
    }
    return { ...plain, privateGid: lookedUpPrivateGid() };
  };
  // strictThrough: the node's own directory goes on PATH, so it is judged as
  // the path itself is (issue 255 review); the entry's does not.
  const refusalOf = (real: string, strictThrough: number): RecordedPathRefusal | 'unknown' | null =>
    process.platform === 'win32' ? null : recordedPathVerdict(real, strictThrough, viewerFor);
  const resolved: string[] = [];
  for (const [label, candidate] of [
    ['node', runtime.node],
    ['conductor entry point', runtime.entry],
  ] as const) {
    let real: string | null = null;
    if (path.isAbsolute(candidate) && !controlCharacter.test(candidate)) {
      try {
        real = realpathSync.native(candidate);
      } catch {
        real = null;
      }
    }
    if (real === null || controlCharacter.test(real)) {
      return { recorded: false, reason: `the ${label} running init is not an absolute path to a file that exists` };
    }
    if (!allowed(real)) {
      return {
        recorded: false,
        reason:
          `the ${label} running init, ${real}, is a file in this working tree outside node_modules, ` +
          'and a checkout could change what it runs',
      };
    }
    const refusal = refusalOf(real, label === 'node' ? 1 : 0);
    if (refusal === 'unknown') {
      return {
        recorded: false,
        reason: `the owner and mode of the ${label} running init, ${real}, or of a directory above it, could not be read`,
      };
    }
    if (refusal !== null) {
      return {
        recorded: false,
        reason: recordedPathRefusalText(`the ${label} running init`, real, refusal, label === 'node' ? 'node' : 'conductor'),
      };
    }
    resolved.push(real);
  }
  // The install a worktree with no node_modules/.bin of its own falls back
  // to: by the same rules, or not at all. The owner and mode rule (issue
  // 255) refusing it leaves the node and the entry recorded, and binRefused
  // says which entry and why; `install` is the path either way, so the
  // command directory below is still never the install.
  let bin: string | null = null;
  let install: string | null = null;
  let binRefused: ({ dir: string } & RecordedPathRefusal) | undefined;
  let binUnreadable: string | undefined;
  try {
    const real = realpathSync.native(path.join(root, 'node_modules', '.bin'));
    install = allowed(real) && !controlCharacter.test(real) ? real : null;
  } catch {
    install = null;
  }
  if (install !== null) {
    const refusal = refusalOf(install, 0);
    if (refusal === null) {
      bin = install;
    } else if (refusal === 'unknown') {
      binUnreadable = install;
    } else {
      binRefused = { dir: install, ...refusal };
    }
  }
  // Issue 229: the directory of the conductor command that ran init, the
  // bin directory of links an npm-style global install keeps the gates in,
  // or not at all. Unlike node and entry this is a whole directory the hook
  // puts on PATH, so the rules are stricter. Recorded only when:
  //  - that command resolves to the very entry point recorded above, so an
  //    embedder's own script is never taken for it, and its directory is not
  //    the entry's own (a command that is the entry file, as a pnpm shim
  //    runs it, has no separate directory to record; volta's per-package
  //    bin directory IS recorded, and holds only conductor);
  //  - the directory, resolved through its links (the resolved path is the
  //    one checked and recorded), is outside the working tree altogether,
  //    node_modules included, and is not the recorded bin: the checkout's
  //    own install is already searched, and conductor_bin is used only when
  //    a checkout has none, which an unconditional append would bypass;
  //  - it is outside every git working tree, not only this one (a
  //    superproject's tracked directory, a sibling checkout): git is asked
  //    from the directory itself (workTreeAt), and anything but "not a
  //    repository" records nothing. So a home directory that is itself a
  //    git working tree records nothing;
  //  - nobody but root or, on macOS, an admin, or on linux the user through
  //    a group proved private (issue 247), can add a file to it or swap it,
  //    judged on it and every ancestor (commandDirTrusted). The private
  //    group is looked up only on linux, and only when every refusal without
  //    it is for group write alone, by the user's primary gid
  //    (privateGroupCouldHelp). Any stat or git
  //    failure records nothing.
  // When that last rule refused the directory only because it or an
  // ancestor is writable by a group or by others (commandDirRefusal), and
  // every other condition above holds, the work tree one included, so that
  // removing that write would get it recorded as far as init can tell,
  // commandDirRefused says which entry and who owns it, so init can say why
  // and what to do (issue 247). A directory refused for an owner, or for
  // any other condition, is not reported.
  const entry = resolved[1] as string;
  let commandDir: string | null = null;
  let commandDirRefused: { dir: string; writable: string; owner: 'you' | 'root' } | undefined;
  const command = runtime.command;
  if (command !== undefined && path.isAbsolute(command) && !controlCharacter.test(command)) {
    try {
      const real = realpathSync.native(path.dirname(command));
      if (
        realpathSync.native(command) === entry &&
        statSync(real).isDirectory() &&
        real !== path.dirname(entry) &&
        !isWithin(realRoot, real) &&
        real !== install &&
        !controlCharacter.test(real)
      ) {
        const chain = directoryChain(real);
        const plain: CommandDirViewer = { uid, platform: process.platform };
        const who: CommandDirViewer = privateGroupCouldHelp(chain, plain, primaryGid(uid))
          ? { ...plain, privateGid: lookedUpPrivateGid() }
          : plain;
        if (commandDirTrusted(chain, who)) {
          commandDir = workTreeAt(real) === 'outside' ? real : null;
        } else {
          const refusal = commandDirRefusal(real, chain, who);
          if (refusal !== null && workTreeAt(real) === 'outside') {
            commandDirRefused = { dir: real, ...refusal };
          }
        }
      }
    } catch {
      commandDir = null;
      commandDirRefused = undefined;
    }
  }
  const proved = process.platform === 'linux' ? lookedUpPrivateGid() : undefined;
  return {
    recorded: true,
    node: resolved[0] as string,
    entry,
    bin,
    commandDir,
    privateGid: proved === undefined ? null : String(proved),
    ...(commandDirRefused === undefined ? {} : { commandDirRefused }),
    ...(binRefused === undefined ? {} : { binRefused }),
    ...(binUnreadable === undefined ? {} : { binUnreadable }),
  };
}

/** The policy file as this run leaves it, with what the sentences about it need to know of the hook. */
interface PlannedPolicy extends PolicyInEffect, HookSituation {}

/**
 * The text of a hook file, or undefined. Only of a regular file: opening a
 * FIFO blocks until something writes to it, and a run without --hook, which
 * asks for the wording alone, must not hang on one.
 */
function hookText(file: string): string | undefined {
  try {
    return statSync(file).isFile() ? readIfExists(file) : undefined;
  } catch {
    return undefined;
  }
}

const isHook = (file: string): boolean => (hookText(file) ?? '').trim().length > 0;

/**
 * Under an installed husky 9 the file git starts is husky's dispatcher, which
 * is there whether or not the repository has a hook, so only the tracked file
 * counts.
 */
function hookInPlaceAt(location: HookLocation): boolean {
  return isHook(location.hookPath) || (location.huskyByShape === null && isHook(location.executedHookPath));
}

/** Conductor's own hook at the place init writes one, as a path to show; or null. */
function conductorHookIn(location: HookLocation, root: string): string | null {
  const file = location.hookPath;
  if (hookText(file)?.includes(MANAGED_HOOK_MARKER) !== true) {
    return null;
  }
  return isWithin(root, file) ? path.relative(root, file).split(path.sep).join('/') : file;
}

/** What is on disk already, for a run without --hook: words only, so nothing it meets may fail the run. */
function hooksOnDisk(cwd: string, root: string): Pick<HookSituation, 'hookInPlace' | 'conductorHook'> {
  try {
    const location = hookLocationFor(cwd, root);
    return { hookInPlace: hookInPlaceAt(location), conductorHook: conductorHookIn(location, root) };
  } catch {
    return { hookInPlace: false, conductorHook: null };
  }
}

export function planInit(options: InitOptions): InitResult {
  const dryRun = Boolean(options.dryRun);
  const wantsHook = Boolean(options.hook);
  const actions: InitAction[] = [];
  const conflicts: InitConflict[] = [];
  const writes: InitResult['writes'] = [];
  const records: InitResult['records'] = [];

  const base: InitResult = {
    ok: false,
    dryRun,
    alreadyInstalled: false,
    actions,
    conflicts,
    hookPath: '',
    hookManager: 'native',
    hookRequested: wantsHook,
    repoRoot: '',
    adoptedFrom: null,
    writes,
    records,
  };

  // Both flags are entirely about the hook -- replacing a gate's own, or
  // overwriting one somebody edited -- so neither means anything without
  // --hook, and running one anyway silently does nothing rather than erroring
  // is how a flag typed on the command line gets ignored without a word.
  // Checked before anything about the repository, because this is wrong
  // however the repository looks.
  if (!wantsHook && (options.adopt || options.force)) {
    const flag = options.adopt ? '--adopt' : '--force';
    conflicts.push({
      path: flag,
      reason: 'flag-requires-hook',
      guidance:
        `${flag} only makes sense together with --hook: without --hook, init writes no ` +
        `pre-commit hook, so there is nothing for ${flag} to act on. Add --hook to the command, ` +
        `or drop ${flag} if you only want the policy file.`,
    });
    return base;
  }

  const root = repoRootOf(options.cwd);
  if (root === null) {
    conflicts.push({
      path: '.git',
      reason: 'not-a-git-repository',
      guidance: 'Run "git init" first: a pre-commit hook has nothing to attach to otherwise.',
    });
    return base;
  }

  const platform = options.platform ?? process.platform;
  const effective = policyInEffect(root, options.pathValue);

  if (!wantsHook) {
    actions.push({
      kind: 'skip',
      path: 'pre-commit hook',
      detail: 'not written: pass --hook to add one',
    });
    return finishPlanWithoutHook(
      options,
      root,
      { ...effective, platform, ...hooksOnDisk(options.cwd, root) },
      base,
      actions,
      writes,
      records
    );
  }

  const location = hookLocationFor(options.cwd, root);
  const policy: PlannedPolicy = {
    ...effective,
    platform,
    hookInPlace: hookInPlaceAt(location),
    conductorHook: conductorHookIn(location, root),
  };
  // Before any branch about the hook file, so that it also answers a re-run
  // over conductor's own hook, and so that a hook in the way is reported in
  // the same run. Every branch below that refuses adds its own conflict; the
  // check before the last return refuses when none of them did.
  const noGate = hookRefusalFor(policy, policy);
  if (noGate !== null) {
    conflicts.push({ path: 'pre-commit hook', reason: 'no-commit-stage-gate', guidance: noGate });
  }
  const hooks = location.hooks;
  // A configured hooks directory that is not there (issue 215): git runs no
  // pre-commit hook from it, conductor's or anybody's, and says nothing.
  const hooksDirMissing = hooks.configured && !existsSync(hooks.dir);
  if (hooks.outside) {
    conflicts.push({
      path: hooks.dir,
      reason: 'hooks-path-outside-repository',
      guidance:
        `core.hooksPath points at ${hooks.dir}, outside this repository. Writing there would ` +
        'install this repository hook on every repository on the machine. ' +
        (hooksDirMissing
          ? 'That directory does not exist, so git runs no pre-commit hook in this repository at all ' +
            'right now, conductor\'s or any other. '
          : '') +
        'Set a repository-local core.hooksPath (git config core.hooksPath .git/hooks) and re-run init.',
    });
    return refuseHook(options, root, policy, base, actions, writes, records, {
      hookPath: '',
      hookManager: 'native',
    });
  }

  if (hooks.linked && !hooks.configured) {
    const common = realOrResolved(
      path.resolve(options.cwd, gitPath(options.cwd, ['rev-parse', '--git-common-dir']) ?? '.git')
    );
    const mainCheckout = path.basename(common) === '.git' ? path.dirname(common) : null;
    conflicts.push({
      path: 'pre-commit hook',
      reason: 'linked-worktree',
      guidance:
        "This is a linked worktree, and git runs the main checkout's pre-commit hook for every worktree, " +
        `so run "conductor init --hook" from the main checkout${mainCheckout === null ? '' : ` (${mainCheckout})`} ` +
        'instead, where it installs the one hook every worktree runs.',
    });
    return refuseHook(options, root, policy, base, actions, writes, records, {
      hookPath: '',
      hookManager: 'native',
    });
  }

  // What git executes, and the hook init writes, are both decided in
  // hookLocationFor; see there for the husky redirect.
  const { executedHookPath, huskyDeclaredIn } = location;
  const executedHook = readIfExists(executedHookPath);

  if (location.huskyByShape === null) {
    const rel = path.relative(root, executedHookPath).split(path.sep).join('/');

    if (executedHook !== undefined) {
      const generatedBy = detectGeneratedHook(executedHook);
      if (generatedBy !== null) {
        conflicts.push({
          path: rel,
          reason: 'generated-hook',
          guidance: generatedHookGuidance(generatedBy, rel),
        });
        return refuseHook(options, root, policy, base, actions, writes, records, {
          hookPath: executedHookPath,
          hookManager: generatedBy,
        });
      }
    }

    // The installed file first, then the declaration. The file says what is
    // there now; the declaration says what the next install will put there,
    // and on a fresh clone it is the only one of the two that exists. Either
    // alone is enough, and the refusal is the same either way: only the
    // opening sentence of the guidance changes, so a reader is told which of
    // the two was actually seen.
    //
    // This is checked only on the native path, and only where git actually
    // runs .git/hooks. BOTH conditions are about the same fact: these two
    // managers write .git/hooks/pre-commit directly and neither one reads
    // core.hooksPath. Under husky, and under any other configured hooks
    // directory, the file they rewrite is not the file git runs, so the
    // umbrella's hook is in no danger from them and a refusal would name a
    // file the manager never touches while blocking an install that is
    // perfectly safe.
    const fromHook = executedHook === undefined ? null : detectManagedHook(executedHook);
    const declared: ManagedDeclaration | null =
      fromHook === null
        ? declaredManagedHooks(root)
        : { manager: fromHook, detectedIn: { kind: 'hook' } };
    const managedBy = hooks.isDefault ? declared : null;
    if (managedBy !== null) {
      conflicts.push({
        path: rel,
        reason: 'managed-hooks',
        guidance: managedHooksGuidance(managedBy.manager, rel, managedBy.detectedIn),
      });
      return refuseHook(options, root, policy, base, actions, writes, records, {
        hookPath: executedHookPath,
        hookManager: managedBy.manager,
      });
    }

    // HUSKY ON A FRESH CLONE is decided in hookLocationFor, which runs
    // before this and is the one place the hook path is computed.
  }
  const huskyDir = location.huskyDir;
  const husky = huskyDir !== null;

  const hookManager: HookManager = husky ? 'husky' : 'native';
  const hookPath = location.hookPath;
  const relHook = path.relative(root, hookPath).split(path.sep).join('/');

  // Issue 215: the runtime this init was run with, recorded into the hook
  // where recordRuntime allows it. The hook every branch below writes, and
  // the one an installed hook is compared against, is this one.
  if (options.runtime !== undefined) {
    base.hookRuntime = recordRuntime(options.cwd, root, hookPath, options.runtime);
  }
  const expectedHook =
    base.hookRuntime?.recorded === true
      ? renderHook({
          node: base.hookRuntime.node,
          entry: base.hookRuntime.entry,
          bin: base.hookRuntime.bin,
          commandDir: base.hookRuntime.commandDir,
          privateGid: base.hookRuntime.privateGid ?? null,
        })
      : HOOK;

  // Under husky this is the TRACKED file, never the dispatcher: reading the
  // dispatcher reported a real gate hook as foreign, which is exactly what
  // made --adopt unable to adopt it.
  const existingHook = readIfExists(hookPath);
  let adoptedFrom: AdoptedHook | null = null;

  if (existingHook !== undefined && existingHook.includes(MANAGED_HOOK_MARKER)) {
    // The marker alone used to end the matter, and that was a bug with a
    // long fuse. A hook an OLDER conductor wrote carries the same marker, so
    // it was skipped for ever: it kept running that version's command line
    // after the hook text changed, and it never entered the new manifest, so
    // a later --revert walked past it and left it behind. What the marker
    // actually settles is whose hook this is, not which version of it, so
    // the digest has to decide the rest.
    const installed = sha256(existingHook);
    const recorded = recordedHookSha(root);
    if (installed === sha256(expectedHook)) {
      // Nothing to WRITE for the hook. The policy file is still checked
      // below, so a repository whose policy file was deleted can get it
      // back, and the manifest gets the same treatment: a hook that is
      // already exactly right but is missing from the manifest has to be
      // recorded, or --revert has no record that the hook is the
      // umbrella's, reports success, and leaves it running. A git clean, a
      // deleted .guardrails directory and an install from before there were
      // manifests all land in that state.
      if (recorded === installed) {
        actions.push({
          kind: 'skip',
          path: relHook,
          detail: 'already installed by conductor init',
        });
      } else {
        actions.push({
          kind: 'skip',
          path: relHook,
          detail: 'already installed, and recorded in the manifest, which had lost it',
        });
        records.push({ path: hookPath, content: existingHook, kind: 'hook' });
      }
    } else if (
      installed === recorded ||
      isCurrentConductorHook(existingHook) ||
      PREVIOUS_HOOK_SHA256.has(installed) ||
      PREVIOUS_HOOK_SHA256.has(previousConductorHookSha256(existingHook) ?? '')
    ) {
      // On disk it is exactly what the manifest says a previous init wrote,
      // so nobody has touched it since and it is the umbrella's to replace.
      // Or, with no manifest to ask (a git clean removes .guardrails), it is
      // byte for byte a hook some conductor wrote: this version's text with
      // a different recorded node or conductor (issue 215), or a body a
      // released version shipped.
      if (noGate !== null && installed !== recorded) {
        // The write is dropped below, and with no record of this hook
        // --revert, the way out the refusal leaves, would not touch it.
        records.push({ path: hookPath, content: existingHook, kind: 'hook' });
      }
      actions.push({
        kind: 'write',
        path: relHook,
        detail:
          installed === recorded
            ? 'update: the installed hook is from an older conductor, or records a different node or conductor'
            : isCurrentConductorHook(existingHook)
              ? 'update: the installed hook is this conductor\'s, recording a different node or conductor'
              : PREVIOUS_HOOK_SHA256.has(installed)
                ? 'update: the installed hook is from an older conductor, byte for byte the body a release wrote'
                : 'update: the installed hook is from an older conductor, the body a release wrote apart from the paths it recorded',
      });
      writes.push({ path: hookPath, content: expectedHook, executable: true, kind: 'hook' });
    } else if (options.force) {
      actions.push({
        kind: 'write',
        path: relHook,
        detail: 'replace (--force, the managed hook had been edited)',
      });
      writes.push({ path: hookPath, content: expectedHook, executable: true, kind: 'hook' });
    } else {
      // It matches neither this version's hook nor the recorded one, which
      // includes the case where there is no manifest to check against. The
      // marker says it started as ours; the digest says it is not any more,
      // and an edited hook is somebody's working setup whatever comment sits
      // at the top of it.
      conflicts.push({
        path: relHook,
        reason: 'changed-since-init',
        guidance: editedManagedGuidance(relHook),
      });
      return refuseHook(options, root, policy, base, actions, writes, records, { hookPath, hookManager });
    }
  } else if (existingHook !== undefined && existingHook.trim().length > 0) {
    const gateProduct = detectGateHook(existingHook);
    if (gateProduct === null) {
      conflicts.push({
        path: relHook,
        reason: 'foreign-hook',
        guidance:
          foreignGuidance(relHook) +
          // On a fresh husky clone the tracked hook is not run by anything yet.
          (huskyDeclaredIn === null ? '' : foreignHuskyNote(declaredHuskyVersion(root))),
      });
      return refuseHook(options, root, policy, base, actions, writes, records, { hookPath, hookManager });
    }
    const hookGates = gatesInHook(existingHook, gateProduct);
    const wouldDrop = adoptRefusalFor(policy, hookGates);
    if (!options.adopt) {
      const now =
        policy.policy === null
          ? `--adopt is refused until ${POLICY_FILE_NAME} parses.`
          : wouldDrop === null
            ? null
            : `--adopt would be refused now: ${wouldDrop}`;
      conflicts.push({
        path: relHook,
        reason: 'gate-hook',
        guidance: gateHookGuidance(gateProduct, relHook, now),
      });
      return refuseHook(options, root, policy, base, actions, writes, records, { hookPath, hookManager });
    }
    if (wouldDrop !== null) {
      conflicts.push({ path: relHook, reason: 'adopt-would-drop-gate', guidance: wouldDrop });
      return refuseHook(options, root, policy, base, actions, writes, records, { hookPath, hookManager });
    }
    adoptedFrom = {
      product: gateProduct,
      content: existingHook,
      mode: statSync(hookPath).mode & 0o777,
    };
    actions.push({
      kind: 'write',
      path: relHook,
      detail: `adopt: replace ${gateProduct}'s own hook (restored by --revert)`,
    });
    writes.push({ path: hookPath, content: expectedHook, executable: true, kind: 'hook' });
  } else {
    const created = existingHook === undefined ? 'create' : 'replace an empty file';
    actions.push({
      kind: 'write',
      path: relHook,
      // Say the redirect out loud in --dry-run: somebody reading it in a
      // husky repository is entitled to know why the path on screen is not
      // the one core.hooksPath points at. The shim's state is reported
      // here, where it informs, rather than tested in the rule, where it
      // would send a cleaned repository back into the trap.
      detail: huskyDeclaredIn !== null
        ? `${created}: ${freshHuskyDetail(huskyDeclaredIn, declaredHuskyVersion(root))}`
        : husky
        ? `${created}: husky runs ${path
            .relative(root, executedHookPath)
            .split(path.sep)
            .join('/')}, which execs this tracked file${
            huskyShimPresent(hooks.dir)
              ? ''
              : ' (husky is not installed right now: its generated directory is empty or gone, and the next install restores it)'
          }`
        : hooksDirMissing
        ? `${created}: core.hooksPath points at ${path.relative(root, hooks.dir).split(path.sep).join('/')}, ` +
          'which does not exist, so git has run no pre-commit hook in this repository until this hook is written'
        : created,
    });
    writes.push({ path: hookPath, content: expectedHook, executable: true, kind: 'hook' });
  }

  if (conflicts.length > 0) {
    // No gate would run at commit, and nothing above refused: whatever was
    // planned for the hook file is dropped, and a hook already there stays.
    // A lost record of that hook is still put back, so --revert can take it.
    actions.length = 0;
    writes.length = 0;
    if (records.length > 0) {
      actions.push({
        kind: 'skip',
        path: relHook,
        detail: 'left as it is, and recorded in the manifest, which had lost it',
      });
    }
    return refuseHook(options, root, policy, base, actions, writes, records, { hookPath, hookManager });
  }

  return finishPlan(options, root, policy, base, actions, writes, records, {
    hookPath,
    hookManager,
    adoptedFrom,
  });
}

/**
 * The tail every path through planInit shares once the hook question is
 * settled, one way or the other: the policy file, which is never rewritten
 * once it exists, and the manifest action, which is work even when nothing
 * is written because the manifest itself still has to be rebuilt.
 */
function finishPlan(
  options: InitOptions,
  root: string,
  policy: PlannedPolicy,
  base: InitResult,
  actions: InitAction[],
  writes: InitResult['writes'],
  records: InitResult['records'],
  hook: { hookPath: string; hookManager: HookManager; adoptedFrom: AdoptedHook | null }
): InitResult {
  const notes: string[] = [];
  // The directories the hook puts after the committing shell's PATH.
  const runtime = base.hookRuntime?.recorded === true ? base.hookRuntime : null;
  const hookDirs = runtime === null ? [] : [path.dirname(runtime.node), runtime.commandDir ?? ''];
  const adopted = hook.adoptedFrom;
  const warnings = [
    ...commitWarnings(policy, {
      ...policy,
      root,
      wantsHook: Boolean(options.hook),
      refused: base.conflicts.length > 0,
      adopting: adopted !== null,
      hookPathValue: [options.pathValue, ...hookDirs].join(path.delimiter),
    }),
    ...(adopted === null ? [] : adoptNotes(policy, gatesInHook(adopted.content, adopted.product))),
  ];
  if (!policy.exists) {
    const { detected } = policy;
    writes.push({
      path: policy.path,
      content: policy.text,
      executable: false,
      kind: 'policy',
    });
    actions.push({ kind: 'write', path: POLICY_FILE_NAME, detail: 'create' });
    // What the first run will show, said once at the point the history gate is
    // switched on, and first among the notes: it is the one that surprises.
    // Words only: it changes no policy key and no verdict.
    if (detected.has('secrets-history')) {
      notes.push(
        `Note: a run with no base judges all of git history${
          detected.has('vulnerabilities') ? ' and every lockfile' : ''
        }; on a pull request the secrets gate (vault-guard), when enabled, reads the whole tree, ` +
          `so a secret already there blocks until removed or accepted.`
      );
      if (gitOutput(root, ['rev-parse', '--is-shallow-repository']) === 'true') {
        notes.push(
          'Note: this checkout is shallow, so the history gate will not run here until it is unshallowed ' +
            '(git fetch --unshallow), and CI needs fetch-depth: 0 on actions/checkout. The gate stays enabled.'
        );
      }
    }
    notes.push(...warnings);
    // An external gate is enabled because its tool is on THIS machine's PATH.
    // Nothing installs it anywhere else: the Action installs only the npm
    // packages, so a workflow that does not install it too reports the gate
    // could-not-run on the first pull request.
    const external = GATE_ROLES.filter(
      (role) => detected.has(role) && !profileFor(PRODUCT_FOR_ROLE[role]).managed
    ).map((role) => `${role} (${PRODUCT_FOR_ROLE[role]})`);
    if (external.length > 0) {
      const one = external.length === 1;
      notes.push(
        `WARNING: ${external.join(' and ')} ${one ? 'is' : 'are'} enabled only because ` +
          `${one ? 'its tool was' : 'their tools were'} found on this machine's PATH; your CI ` +
          `workflow must install ${one ? 'it' : 'them'} too, conductor does not. A teammate or a CI ` +
          `job without ${one ? 'it' : 'them'} gets conductor/gate-missing and exit 2; set enabled: ` +
          `false in ${POLICY_FILE_NAME} if that is not wanted.`
      );
    }
    notes.push(...lookupNotes(policy, root));
  } else {
    notes.push(...warnings);
    // Never rewritten. The policy file is the one artifact a user edits by
    // hand, and re-running init must not have an opinion about their edits.
    actions.push({
      kind: 'skip',
      path: POLICY_FILE_NAME,
      detail: 'already present, left exactly as it is',
    });
    notes.push(...missingRoleNotes(policy.policy));
  }
  notes.push(...lockfileNotes(policy, root));

  // A record with nothing to write is still work: the manifest has to be
  // rebuilt, so this is not an "already installed, nothing to do" run.
  const alreadyInstalled = writes.length === 0 && records.length === 0;
  if (!alreadyInstalled) {
    actions.push({ kind: 'write', path: MANIFEST_RELATIVE_PATH, detail: 'record what init wrote' });
  }

  // The manifest names absolute paths on this machine, so it is never meant
  // to be committed. Appended to .gitignore when that can be done without
  // touching a single existing line; otherwise the line to add is printed.
  const ignore = alreadyInstalled ? null : planGitignore(root);
  if (ignore !== null && ignore.kind === 'append') {
    actions.push({
      kind: 'write',
      path: '.gitignore',
      detail: ignore.creates
        ? `create with "${GITIGNORE_LINE}" (the per-machine manifest); --revert leaves it`
        : `append "${GITIGNORE_LINE}" (the per-machine manifest); no other line is changed, and --revert leaves it`,
    });
  } else if (ignore !== null) {
    notes.push(
      `Note: ${MANIFEST_RELATIVE_PATH} is not ignored by git and init did not change .gitignore ` +
        `(${ignore.why}). Add the line "${GITIGNORE_LINE}" to it yourself: the manifest records ` +
        'paths on this machine and is not meant to be committed.'
    );
  }

  return {
    ...base,
    ok: true,
    alreadyInstalled,
    ...(ignore !== null && ignore.kind === 'append' ? { gitignoreAppend: ignore.path } : {}),
    hookPath: hook.hookPath,
    hookManager: hook.hookManager,
    repoRoot: root,
    adoptedFrom: hook.adoptedFrom,
    writes,
    records,
    notes,
  };
}

/** The line init adds to .gitignore for the per-machine manifest. */
export const GITIGNORE_LINE = '.guardrails/';

/** `creates` when the append makes the file: there is no .gitignore yet. */
type GitignorePlan = { kind: 'append'; path: string; creates: boolean } | { kind: 'print'; why: string };

/**
 * Whether init can append GITIGNORE_LINE to .gitignore, or why not, or null
 * when git already ignores the manifest (by any rule, in any ignore file).
 *
 * APPEND ONLY. Init never rewrites a file it did not write: the line goes at
 * the end of an existing .gitignore, after a newline if the file lacks a
 * final one, or into a new .gitignore. A .gitignore that is a symbolic link,
 * not a regular file, or resolves outside the repository is left alone and
 * the line is printed instead. Not recorded in the manifest, so --revert
 * never removes or rewrites .gitignore.
 */
function planGitignore(root: string): GitignorePlan | null {
  const probe = spawnSync('git', [...NO_REPOSITORY_IN_FILES, 'check-ignore', '-q', '--no-index', MANIFEST_RELATIVE_PATH], {
    cwd: root,
    stdio: 'ignore',
  });
  if (probe.status === 0) {
    return null;
  }
  if (probe.status !== 1) {
    return { kind: 'print', why: 'git could not say whether it is already ignored' };
  }
  const target = path.join(root, '.gitignore');
  let info;
  try {
    info = lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'append', path: target, creates: true };
    }
    return { kind: 'print', why: '.gitignore could not be read' };
  }
  if (info.isSymbolicLink()) {
    return { kind: 'print', why: '.gitignore is a symbolic link' };
  }
  if (!info.isFile()) {
    return { kind: 'print', why: '.gitignore is not a regular file' };
  }
  return { kind: 'append', path: target, creates: false };
}

/** Appends the line without following a link swapped in after planning. */
function appendGitignore(target: string): void {
  const existing = readIfExists(target);
  const lead = existing !== undefined && existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const fd = openSync(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | noFollow, 0o666);
  try {
    writeSync(fd, `${lead}${GITIGNORE_LINE}\n`);
  } finally {
    closeSync(fd);
  }
}

/**
 * On an existing policy file, the roles it has no entry for, with the two
 * lines that add each. The file itself is never touched; this only says what
 * a newer conductor knows about that an older init did not write.
 */
function missingRoleNotes(policy: Policy | null): string[] {
  if (policy === null) {
    return [
      `Note: ${POLICY_FILE_NAME} does not parse, so init could not list the gate roles it lacks. ` +
        '"conductor run" says why.',
    ];
  }
  const missing = GATE_ROLES.filter((role) => policy.gates[role] === undefined);
  if (missing.length === 0) {
    return [];
  }
  return [
    `Note: ${POLICY_FILE_NAME} has no entry for ${missing.length} gate role(s): ${missing.join(', ')}. ` +
      'To add one, put its two lines under "gates:" (a role listed is enabled unless it also says ' +
      'enabled: false):',
    ...missing.flatMap((role) => [`  ${role}:`, `    product: ${PRODUCT_FOR_ROLE[role]}`]),
  ];
}

/**
 * The whole plan when --hook was not given: no hook is planned, a hook on
 * disk only words the warnings, and no hook conflict can block the policy
 * file from being written. A repository wired for husky, or already hooked by another
 * gate, gets its policy file exactly as readily as one with nothing wired at
 * all, because none of that is in this run's way when it never touches
 * .git/hooks.
 */
function finishPlanWithoutHook(
  options: InitOptions,
  root: string,
  policy: PlannedPolicy,
  base: InitResult,
  actions: InitAction[],
  writes: InitResult['writes'],
  records: InitResult['records']
): InitResult {
  return finishPlan(options, root, policy, base, actions, writes, records, {
    hookPath: '',
    hookManager: 'native',
    adoptedFrom: null,
  });
}

/**
 * The plan when --hook was given and the hook is refused (issue 206): the
 * refusal is about the hook alone, so everything else is planned exactly as
 * on a run without --hook. Refusing the policy file too left a machine with
 * a global core.hooksPath two commands from done, and the first of the two
 * said "nothing was written" about a file nothing was wrong with. `ok` stays
 * false: the hook the command was asked for is not there, and the exit code
 * says so.
 *
 * Called only with no hook write planned, or with it dropped first, so the
 * plan it returns never touches the hook file.
 */
function refuseHook(
  options: InitOptions,
  root: string,
  policy: PlannedPolicy,
  base: InitResult,
  actions: InitAction[],
  writes: InitResult['writes'],
  records: InitResult['records'],
  hook: { hookPath: string; hookManager: HookManager }
): InitResult {
  return {
    ...finishPlan(options, root, policy, base, actions, writes, records, { ...hook, adoptedFrom: null }),
    ok: false,
    hookRefused: true,
    hookRefusal: { hookInPlace: policy.hookInPlace, policyParses: policy.policy !== null },
  };
}

/**
 * Whether git tracks the manifest: it is in the index, or in HEAD, under any
 * spelling of its case (the `:(icase)` pathspec), because a case-insensitive
 * file system reads `.Guardrails/manifest.json` through the lower-case path.
 * Fails closed: a git that cannot answer counts as tracked. The one HEAD that
 * legitimately has nothing in it is an unborn one, a repository with no
 * commits yet, recognised explicitly: HEAD names a branch and no ref by that
 * name exists.
 */
function manifestTracked(root: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const pathspec = `:(icase)${MANIFEST_RELATIVE_PATH}`;
  const inIndex = gitOutput(root, ['ls-files', '--', pathspec], env);
  if (inIndex === null || inIndex.length > 0) {
    return true;
  }
  if (gitOutput(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], env) === null) {
    const branch = gitOutput(root, ['symbolic-ref', '--quiet', 'HEAD'], env);
    const unborn =
      branch !== null &&
      branch.length > 0 &&
      gitOutput(root, ['for-each-ref', '--format=%(refname)', branch], env) === '';
    return !unborn;
  }
  // ls-tree takes no pathspec magic, so HEAD is compared with the empty tree,
  // which lists every path HEAD has that matches the case-insensitive spec.
  const emptyTree = gitOutput(root, ['hash-object', '-t', 'tree', '--stdin'], env);
  if (emptyTree === null) {
    return true;
  }
  const inHead = gitOutput(
    root,
    ['diff', '--name-only', '--no-renames', '--no-ext-diff', emptyTree, 'HEAD', '--', pathspec],
    env
  );
  return inHead === null || inHead.length > 0;
}

/** The conflict for a manifest path that resolves outside the repository. */
function manifestOutsideConflict(): InitConflict {
  return {
    path: MANIFEST_RELATIVE_PATH,
    reason: 'manifest-path-outside-repository',
    guidance:
      `${MANIFEST_RELATIVE_PATH} resolves outside this repository (it, or .guardrails, is a ` +
      'symbolic link pointing out of the checkout), so nothing was written. Replace the link ' +
      'with a real directory or file inside the repository and re-run.',
  };
}

/**
 * Writes the manifest without following a symbolic link at its own path:
 * O_NOFOLLOW where the platform has it, so a link swapped in after the
 * containment check is refused by the kernel rather than followed.
 */
function writeManifestFile(target: string, body: string): void {
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const fd = openSync(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | noFollow, 0o666);
  try {
    writeSync(fd, body);
  } finally {
    closeSync(fd);
  }
}

export function applyInit(plan: InitResult, options: InitOptions): InitResult {
  // A refused hook is the one not-ok plan that still has something to write:
  // the policy file and the manifest (issue 206). It stays not ok throughout.
  if (!plan.ok && plan.hookRefused !== true) {
    return plan;
  }
  if (plan.dryRun || plan.alreadyInstalled) {
    return withInactiveHookNote(plan);
  }

  // What a previous init recorded. An upgrade rewrites the hook and nothing
  // else, so a manifest built purely from this run's writes would forget the
  // policy file it wrote last time, and would forget the gate hook --adopt
  // replaced -- and the manifest is the only copy of that hook anywhere, so
  // forgetting it makes the gate's own hook unrestorable.
  const previous = readManifest(plan.repoRoot);

  const manifest: Manifest = {
    version: 1,
    files: [],
    adopted:
      plan.adoptedFrom === null
        ? (previous?.adopted ?? null)
        : {
            path: plan.hookPath,
            content: plan.adoptedFrom.content,
            product: plan.adoptedFrom.product,
            mode: plan.adoptedFrom.mode,
          },
  };

  // Contain every path before writing, the same rule revert applies. These
  // paths are computed by planning rather than read straight from the manifest,
  // but the adopted record is carried forward from the committed manifest, and
  // a write that lands outside the repository is a write apply should refuse
  // whatever produced the path.
  // The manifest's own path first, and before any write at all, so the
  // manifest is written inside the repository or nothing is written.
  if (!manifestPathInsideRepo(plan.repoRoot, path.join(plan.repoRoot, MANIFEST_RELATIVE_PATH))) {
    return { ...plan, ok: false, hookRefused: false, conflicts: [...plan.conflicts, manifestOutsideConflict()] };
  }
  const escaping = [
    ...plan.writes.map((write) => write.path),
    ...(manifest.adopted === null ? [] : [manifest.adopted.path]),
  ].filter((candidate) => !manifestPathInsideRepo(plan.repoRoot, candidate));
  if (escaping.length > 0) {
    return {
      ...plan,
      ok: false,
      hookRefused: false,
      conflicts: [
        ...plan.conflicts,
        ...escaping.map((candidate) => ({
          path: candidate,
          reason: 'manifest-path-outside-repository' as const,
          guidance:
            `${candidate} resolves outside this repository, so nothing was written. Apply ` +
            'contains every path it writes to the repository.',
        })),
      ],
    };
  }

  try {
    for (const write of plan.writes) {
      mkdirSync(path.dirname(write.path), { recursive: true });
      writeFileSync(write.path, write.content, 'utf8');
      if (write.executable) {
        // Set after the write rather than through the write's mode option:
        // an existing file keeps its own mode when written through, and git
        // will not run a hook it cannot execute. A hook that silently never
        // runs is indistinguishable from no gate at all.
        chmodSync(write.path, (statSync(write.path).mode & 0o777) | 0o755);
      }
      manifest.files.push({ path: write.path, sha256: sha256(write.content), kind: write.kind });
    }

    // Files already correct on disk that the manifest had lost. Nothing is
    // written for these; the entry is the whole point.
    for (const record of plan.records) {
      manifest.files.push({
        path: record.path,
        sha256: sha256(record.content),
        kind: record.kind,
      });
    }

    // Everything a previous init recorded and this one did not rewrite. The
    // fresh entries come first so the newly written digests are what a
    // reader sees at the top of the file.
    const rewritten = new Set([
      ...plan.writes.map((write) => write.path),
      ...plan.records.map((record) => record.path),
    ]);
    for (const file of previous?.files ?? []) {
      if (!rewritten.has(file.path)) {
        manifest.files.push(file);
      }
    }

    const manifestPath = path.join(plan.repoRoot, MANIFEST_RELATIVE_PATH);
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeManifestFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    // Last, and contained like every other write: a .gitignore resolving
    // outside the repository is never appended to.
    if (plan.gitignoreAppend !== undefined && manifestPathInsideRepo(plan.repoRoot, plan.gitignoreAppend)) {
      appendGitignore(plan.gitignoreAppend);
    }
  } catch (err) {
    return {
      ...plan,
      ok: false,
      hookRefused: false,
      conflicts: [
        ...plan.conflicts,
        {
          path: plan.repoRoot,
          reason: 'write-failed',
          guidance: `Could not finish writing: ${(err as Error).message}`,
        },
      ],
    };
  }

  void options;
  return withInactiveHookNote(plan);
}

export interface RevertResult {
  ok: boolean;
  actions: InitAction[];
  conflicts: InitConflict[];
  /**
   * A dry run planned the revert and touched nothing. The actions describe
   * what it WOULD have removed or restored, and `ok` is what the same revert
   * would have returned for real, so `--revert --dry-run` exits the way the
   * revert it previews would.
   */
  dryRun: boolean;
}

/**
 * The environment for every git call revert makes (issue 236): git finds
 * the repository from the directory revert runs in, as workTreeAt does,
 * and never from GIT_DIR, GIT_WORK_TREE or GIT_COMMON_DIR, and reads no
 * index but that repository's own (GIT_INDEX_FILE, which ls-files would
 * read to say whether a path is tracked). With GIT_DIR set to a nested
 * repository's git directory, the hook in that repository read as init's
 * own, and a forged manifest in the outer one got it removed.
 * GIT_CONFIG_COUNT and its keys are kept: the command a refusal below
 * prints sets core.hooksPath for one run that way.
 */
function revertGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
    delete env[name];
  }
  return env;
}

/**
 * Whether git says `key` is not set anywhere it reads: exit 1 with nothing
 * printed. Set, or any other answer, is false.
 */
function gitConfigUnset(cwd: string, key: string, env: NodeJS.ProcessEnv): boolean {
  const probe = spawnSync('git', [...NO_REPOSITORY_IN_FILES, 'config', '--get-all', key], {
    cwd,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return probe.error === undefined && probe.status === 1 && probe.stdout === '';
}

/** One place core.hooksPath is set, with git's words for its scope and origin. */
interface ConfigEntry {
  scope: string;
  origin: string;
}

/** Every core.hooksPath git reads, in its order, so the last is the one it uses. Empty when git does not say. */
function hooksPathEntries(cwd: string, env: NodeJS.ProcessEnv): ConfigEntry[] {
  const fields = (
    gitOutput(cwd, ['config', '-z', '--show-scope', '--show-origin', '--get-all', 'core.hooksPath'], env) ?? ''
  ).split('\0');
  // scope, origin and value for each entry, then the empty field after the last NUL.
  if (fields.length < 4 || (fields.length - 1) % 3 !== 0) {
    return [];
  }
  const entries: ConfigEntry[] = [];
  for (let index = 0; index + 3 < fields.length; index += 3) {
    entries.push({ scope: fields[index] ?? '', origin: fields[index + 1] ?? '' });
  }
  return entries;
}

/** The file a `file:` origin names. A relative one is git's, relative to the top of the working tree. */
function originFile(root: string, origin: string): string {
  return realOrResolved(path.resolve(root, origin.slice('file:'.length)));
}

/**
 * Whether the core.hooksPath value git uses (the last one it reads) comes
 * from the repository's own config file, or from a global config file
 * itself (issue 236): not from a file either of them includes, a worktree
 * config file, the system file, the command line or the environment, any of
 * which can make the value differ from one checkout or one run to another.
 */
function hooksPathFromOwnConfig(cwd: string, root: string, commonDir: string, env: NodeJS.ProcessEnv): boolean {
  const entries = hooksPathEntries(cwd, env);
  const used = entries[entries.length - 1];
  if (used === undefined || !used.origin.startsWith('file:')) {
    return false;
  }
  const { scope } = used;
  const file = originFile(root, used.origin);
  if (scope === 'local') {
    return file === realOrResolved(path.join(commonDir, 'config'));
  }
  if (scope !== 'global') {
    return false;
  }
  const direct = (
    gitOutput(cwd, ['config', '-z', '--global', '--no-includes', '--show-origin', '--get-all', 'core.hooksPath'], env) ??
    ''
  ).split('\0');
  for (let index = 0; index + 1 < direct.length; index += 2) {
    const own = direct[index] ?? '';
    if (own.startsWith('file:') && realOrResolved(path.resolve(root, own.slice('file:'.length))) === file) {
      return true;
    }
  }
  return false;
}

/**
 * Why a parsed manifest does not have the shape init writes, or null when
 * it does: an object whose `files` is a list and whose `adopted` is null or
 * an object. Anything else is malformed and nothing in it is acted on; a
 * missing `adopted` used to crash revert (issue 236).
 */
function manifestShapeProblem(manifest: unknown): string | null {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    return 'it is not a JSON object';
  }
  const record = manifest as Record<string, unknown>;
  if (!Array.isArray(record.files)) {
    return 'its files is not a list';
  }
  if (!('adopted' in record)) {
    return 'it has no adopted field (null when init adopted no hook)';
  }
  const adopted = record.adopted;
  if (adopted !== null && (typeof adopted !== 'object' || Array.isArray(adopted))) {
    return 'its adopted field is neither null nor an object';
  }
  return null;
}

/**
 * Where a refused hook entry sits, as a core.hooksPath value for one run of
 * revert (issue 236): see formerHooksPath in revertInit.
 */
interface FormerHooksDir {
  value: string;
  printable: boolean;
  risk: string | null;
}

/**
 * The ways out of a refused hook entry that could be the hook init wrote
 * before core.hooksPath changed, with no adopted hook (issue 236). The
 * route through core.hooksPath sets it for ONE run through the environment
 * and never writes git config: a command that sets it, reverts, and sets
 * it back leaves it pointing at the former directory when the restore
 * fails or is interrupted, writes a local key the user never had when the
 * value came from an include or the global file, and has git run that
 * directory's hooks meanwhile for anything else polling the repository.
 * The command is printed only when the value is plain (formerHooksPath),
 * labelled as POSIX sh; otherwise the same route is described in prose.
 * Neither is offered when `former.risk` says why the directory may be the
 * one another checkout runs: then the guidance says what to inspect.
 */
function hookEntryWaysOut(entry: string, former: FormerHooksDir | null): string {
  const byHand =
    `check that ${entry} is the hook init wrote and delete it and ${MANIFEST_RELATIVE_PATH} by hand ` +
    `(${POLICY_FILE_NAME} is left behind for you to remove too)`;
  if (former === null) {
    return `If so, ${byHand}. Otherwise repair or delete the manifest by hand.`;
  }
  if (former.risk !== null) {
    return (
      `If so, no command is printed for it, because ${former.risk}. Before removing anything, ` +
      `check which checkouts run the hooks in ${former.value}: list them with git worktree list, and ` +
      'in each one run git config --show-scope --show-origin --get-all core.hooksPath. If none of ' +
      `them does, ${byHand}. Otherwise repair or delete the manifest by hand.`
    );
  }
  if (!former.printable) {
    return (
      `If so, and ${entry} is the hook init wrote, run --revert once with core.hooksPath set to the ` +
      'directory it is in, through the environment (GIT_CONFIG_COUNT=1, GIT_CONFIG_KEY_0=core.hooksPath ' +
      'and GIT_CONFIG_VALUE_0 set to that directory, git 2.31 or later), which changes no git config; ' +
      `that directory's name is not printed as a command here. Or ${byHand}. Otherwise repair or ` +
      'delete the manifest by hand.'
    );
  }
  const command =
    `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=${shellWord(former.value)} ` +
    'conductor init --revert';
  return (
    `If so, and ${entry} is the hook init wrote, this command (POSIX sh, git 2.31 or later) runs ` +
    `--revert once with core.hooksPath set to ${former.value} and changes no git config: ${command} ` +
    `(add --dry-run first to see what it would remove). Or ${byHand}. Otherwise repair or delete ` +
    'the manifest by hand.'
  );
}

/**
 * Removes exactly what init wrote, and nothing else.
 *
 * A file whose contents no longer match what the manifest recorded is left
 * alone and reported, because that file is now the user's whatever it
 * started as, and a revert that deletes edited work is a revert nobody runs
 * twice. Three rules follow from that, and all three were bugs here first:
 *
 *  1. IF THE HOOK SURVIVES, NOTHING IS REMOVED. Removing the policy file
 *     while leaving an edited hook in place leaves that hook running the
 *     umbrella with nothing to read, so every commit afterwards is refused
 *     with exit 2 -- while revert reported success. The hook is the piece
 *     that depends on the rest, so it decides whether a revert can proceed
 *     at all.
 *
 *  2. THE MANIFEST OUTLIVES A PARTIAL REVERT. It is deleted only once it
 *     holds nothing, because it is the only record of what is left AND, after
 *     an --adopt, the only copy of the gate hook that was replaced. Deleting
 *     it while that content was still needed made the gate's own hook
 *     unrecoverable.
 *
 *  3. A PARTIAL REVERT IS NOT A SUCCESS. It returns ok: false, so the exit
 *     code is non-zero and a script does not read "some of it" as "all of it".
 *
 * `--force` removes a changed file anyway, restoring adopted content if
 * there is any. It is the deliberate way out of every state above.
 */
export function revertInit(options: InitOptions): RevertResult {
  const actions: InitAction[] = [];
  const conflicts: InitConflict[] = [];
  const force = Boolean(options.force);
  // A dry run runs every read and every decision and skips only the writes,
  // so what it reports is exactly what a real revert from the same state would
  // do. The CLI routed --revert past --dry-run and revertInit had no branch
  // for it, so the flag whose help promised it would write nothing performed a
  // real destructive revert.
  const dryRun = Boolean(options.dryRun);
  const env = revertGitEnv();

  const root = repoRootOf(options.cwd, env);
  if (root === null) {
    conflicts.push({
      path: '.git',
      reason: 'not-a-git-repository',
      guidance: 'Nothing to revert: this is not a git repository.',
    });
    return { ok: false, actions, conflicts, dryRun };
  }

  const manifestPath = path.join(root, MANIFEST_RELATIVE_PATH);
  // The manifest itself is contained like every path it names: revert
  // rewrites or removes it, and a symlinked .guardrails (or manifest) would
  // land that write outside the repository.
  if (!manifestPathInsideRepo(root, manifestPath)) {
    conflicts.push(manifestOutsideConflict());
    return { ok: false, actions, conflicts, dryRun };
  }
  // After containment, which answers first and more specifically for a
  // link that points out of the checkout, and before anything else: the
  // file read must be .guardrails/manifest.json
  // itself, spelled exactly, under the real root. On a case-insensitive file
  // system a committed .Guardrails/manifest.json is read through this path
  // while git reports the lower-case spelling untracked, and a .guardrails
  // that is a link to a tracked directory does the same; both would walk
  // around the tracked check below.
  let manifestPresent = true;
  try {
    lstatSync(manifestPath);
  } catch {
    manifestPresent = false;
  }
  if (manifestPresent) {
    let atItsPath = false;
    try {
      atItsPath =
        realpathSync.native(manifestPath) ===
        path.join(realpathSync.native(root), '.guardrails', 'manifest.json');
    } catch {
      atItsPath = false;
    }
    if (!atItsPath) {
      conflicts.push({
        path: MANIFEST_RELATIVE_PATH,
        reason: 'manifest-not-at-its-path',
        guidance:
          `${MANIFEST_RELATIVE_PATH} does not resolve to that exact path in this repository (a ` +
          'different case, or a link), so it cannot be trusted to say what to delete or restore, ' +
          'and nothing was written or removed.',
      });
      return { ok: false, actions, conflicts, dryRun };
    }
  }

  // init writes the manifest and ignores .guardrails/, so a manifest git
  // tracks came from a commit, and a commit can name any path in it, with any
  // content to restore there. Nothing in such a file is acted on.
  if (manifestTracked(root, env)) {
    conflicts.push({
      path: MANIFEST_RELATIVE_PATH,
      reason: 'manifest-tracked',
      guidance:
        `${MANIFEST_RELATIVE_PATH} is committed to this repository, so it cannot be trusted to say ` +
        'what to delete or restore, and nothing was written or removed.',
    });
    return { ok: false, actions, conflicts, dryRun };
  }

  const raw = readIfExists(manifestPath);
  if (raw === undefined) {
    conflicts.push({
      path: MANIFEST_RELATIVE_PATH,
      reason: 'no-manifest',
      guidance:
        `No ${MANIFEST_RELATIVE_PATH}, so there is no record of what init wrote. Nothing was ` +
        "removed: guessing which files were ours is how a revert deletes somebody's work.",
    });
    return { ok: false, actions, conflicts, dryRun };
  }

  // Not routed through readManifest, which answers null for both a missing
  // file and an unparseable one. Revert has to tell those apart: a missing
  // manifest means there is no record to act on, an unreadable one means the
  // record exists and cannot be trusted, and the second is a file somebody
  // has to look at by hand.
  let manifest: Manifest;
  try {
    manifest = JSON.parse(raw) as Manifest;
  } catch {
    conflicts.push({
      path: MANIFEST_RELATIVE_PATH,
      reason: 'manifest-unreadable',
      guidance:
        `${MANIFEST_RELATIVE_PATH} will not parse, so there is no usable record of what init ` +
        'wrote. Nothing was removed and nothing was guessed. Repair the file by hand if you ' +
        'know what belongs in it. If init ran with --adopt, this file holds the only copy of ' +
        'the hook that --adopt replaced, so recover that content from it before deleting ' +
        'anything. Only then delete it and remove the hook and the policy file yourself, and ' +
        're-run init.',
    });
    return { ok: false, actions, conflicts, dryRun };
  }
  const malformed = manifestShapeProblem(manifest);
  if (malformed !== null) {
    conflicts.push({
      path: MANIFEST_RELATIVE_PATH,
      reason: 'manifest-unreadable',
      guidance:
        `${MANIFEST_RELATIVE_PATH} parses, but ${malformed}, so it is not a record init wrote and ` +
        'nothing in it was acted on: nothing was removed and nothing was guessed. Repair the file by ' +
        'hand if you know what belongs in it. If init ran with --adopt, this file may hold the only ' +
        'copy of the hook that --adopt replaced, so recover that content from it before deleting ' +
        'anything.',
    });
    return { ok: false, actions, conflicts, dryRun };
  }

  // Through every link that exists before relativising: root is git's real
  // path, and a recorded path can spell the same place another way (on macOS
  // the temp directory is /var, a link to /private/var), which would
  // otherwise print as a climb out of the repository and back in.
  //
  // The PARENT only, never the last component: a recorded entry that is
  // itself a link is reported by its own name, which is what rmSync would
  // remove, not by where it points.
  const located = (file: string): string | null => {
    const resolved = path.resolve(root, file);
    const parent = resolveThroughLinks(path.dirname(resolved));
    return parent === null ? null : path.join(parent, path.basename(resolved));
  };
  const relative = (file: string): string =>
    path
      .relative(root, located(file) ?? path.resolve(root, file))
      .split(path.sep)
      .join('/');

  // The manifest is untrusted input, so every path it names is contained to
  // the repository before anything is written or deleted. A crafted manifest
  // could otherwise make revert delete a file anywhere on disk, or, through
  // adopted.path, write an executable one anywhere, and exit 0. Refused as a
  // whole rather than skipped one path at a time: a manifest with a path that
  // escapes is a manifest nothing should act on.
  const escaping = [
    ...manifest.files.map((file) => file.path),
    ...(manifest.adopted === null ? [] : [manifest.adopted.path]),
  ].flatMap((candidate): { candidate: string; linkOutside: boolean }[] => {
    if (!manifestPathInsideRepo(root, candidate)) {
      return [{ candidate, linkOutside: false }];
    }
    // manifestPathInsideRepo follows a final link, and rmSync removes the
    // link itself. A link OUTSIDE the root that points at a file inside it
    // passed, and revert removed the link. So where the entry itself sits
    // must be inside the root as well.
    const at = located(candidate);
    return at !== null && !isWithin(realOrResolved(root), at)
      ? [{ candidate, linkOutside: true }]
      : [];
  });
  if (escaping.length > 0) {
    for (const { candidate, linkOutside } of escaping) {
      const where = linkOutside
        ? 'sits outside this repository (a link there pointing into it)'
        : 'resolves outside this repository';
      conflicts.push({
        path: relative(candidate),
        reason: 'manifest-path-outside-repository',
        guidance:
          `${candidate} is recorded in ${MANIFEST_RELATIVE_PATH} but ${where}, so nothing was ` +
          'written or removed. The manifest is not tracked, so anyone who can write in this ' +
          'checkout can edit it, and a path in it that leads out of the repository is not one ' +
          'revert will act on. Repair or delete the manifest by hand.',
      });
    }
    return { ok: false, actions, conflicts, dryRun };
  }

  // Containment to the root is not enough: the git directory is inside it,
  // and a file there is git's own state (deleting .git/HEAD breaks the clone)
  // or a hook git runs on the next commit. The one path under it init ever
  // writes is its own hook, computed here the same way --hook computes it,
  // so every other manifest path that resolves into the git directory, the
  // common git directory or the hooks directory is refused, and adopted
  // content goes back only to that computed hook path.
  //
  // Two computed paths count as init's own hook: the one --hook writes now,
  // and pre-commit in the effective hooks directory, which is where --hook
  // wrote before husky was declared since. A core.hooksPath changed since
  // init is covered only for git's default hooks directory, to delete and
  // never to restore to (formerDefaultHook below, issue 236); a hook entry
  // anywhere else is refused as manifest-hook-path-not-hook, with a command
  // for one run with the former hooks path where one can be printed.
  //
  // In a linked worktree with no core.hooksPath the hook git runs is the
  // main checkout's, which init refuses to write from there, so it is not
  // init's own here and revert does not remove it.
  const location = hookLocationFor(options.cwd, root, env);
  // By real path: a hook path can reach that file through a link (husky's
  // directory, say), and a string compare let it through.
  const mainCheckoutHook =
    location.hooks.linked && !location.hooks.configured ? realFileOrResolved(location.executedHookPath) : null;
  const ownHooks = [...new Set([location.hookPath, location.executedHookPath])].flatMap(
    (hookPath) => {
      const real = realFileOrResolved(hookPath) === mainCheckoutHook ? null : resolveThroughLinks(hookPath);
      return real === null ? [] : [{ hookPath, real, at: located(hookPath) }];
    }
  );
  const realRoot = realOrResolved(root);
  // Both relative to the directory revert runs in when git gives them
  // relative, as --git-common-dir does from a subdirectory.
  const gitDirRaw = gitPath(options.cwd, ['rev-parse', '--git-dir'], env);
  const commonDirRaw = gitPath(options.cwd, ['rev-parse', '--git-common-dir'], env);
  const gitDirs = [gitDirRaw, commonDirRaw]
    .filter((dir): dir is string => dir !== null)
    .map((dir) => path.resolve(options.cwd, dir));
  const commonDir = commonDirRaw === null ? null : path.resolve(options.cwd, commonDirRaw);
  // git's default hooks directory, the one a repository with no
  // core.hooksPath runs: hooks in the common git directory.
  const defaultHooksDir = commonDir === null ? null : path.join(commonDir, 'hooks');
  // root/.git itself as well: in a linked worktree or a submodule it is a
  // FILE pointing at the git directory, not the git directory.
  const guardedDirs = [...gitDirs, path.join(root, '.git')];
  // A core.hooksPath of "." makes the hooks directory the root itself, and
  // an empty one ("/") or "~" with HOME above the repository makes it a
  // directory that holds the root: guarding either would refuse every path
  // in the repository. init never writes a hook there, since it is outside
  // the repository. The git directories stay guarded either way.
  if (!isWithin(realOrResolved(location.hooks.dir), realRoot)) {
    guardedDirs.push(location.hooks.dir);
  }
  const guarded = guardedDirs.flatMap((dir) => {
    const real = resolveThroughLinks(dir);
    return real === null ? [path.resolve(dir)] : [path.resolve(dir), real];
  });
  const ownHookFor = (candidate: string): string | null => {
    const real = resolveThroughLinks(path.resolve(root, candidate));
    return real === null ? null : (ownHooks.find((own) => own.real === real)?.hookPath ?? null);
  };
  // Where an entry itself sits, with only its parent resolved. Judging the
  // resolved target alone let a link under .git/hooks pointing into the
  // working tree pass as a working-tree file, and rmSync then removed the
  // LINK. So a non-hook entry is judged by both spellings: it is refused if
  // either is an own-hook path or inside a guarded directory.
  //
  // The deny set is every hook location, kept apart from ownHooks: that list
  // drops the main checkout's hook, which init does not own, but an entry
  // there is still refused.
  const protectedHooks = new Set<string>();
  for (const hookPath of [location.hookPath, location.executedHookPath]) {
    for (const form of [resolveThroughLinks(hookPath), realFileOrResolved(hookPath), located(hookPath)]) {
      if (form !== null) protectedHooks.add(form);
    }
  }
  if (mainCheckoutHook !== null) protectedHooks.add(mainCheckoutHook);
  const atOwnHook = (candidate: string): boolean => {
    const resolved = path.resolve(root, candidate);
    return [resolveThroughLinks(resolved), realFileOrResolved(resolved), located(candidate)].some(
      (form) => form !== null && protectedHooks.has(form)
    );
  };
  // Why a refused hook entry cannot be the hook init wrote under a hooks
  // directory that has changed since, or null when it could be. Only then is
  // deleting it by hand offered: init writes a regular file named pre-commit,
  // never a link, and never into another repository or git directory. A
  // tracked file is not offered either, even a husky hook init wrote that was
  // committed since: deleting a tracked file is not this guidance's call. A
  // missing entry is left as could-be: there is nothing there to delete.
  const realGitDirs = gitDirs.map(realOrResolved);
  const notInitsHook = (candidate: string): string | null => {
    const at = located(candidate);
    let entry;
    try {
      entry = at === null ? undefined : lstatSync(at);
    } catch {
      entry = undefined;
    }
    if (at === null || entry === undefined) {
      return null;
    }
    if (entry.isSymbolicLink()) {
      return 'it is a link';
    }
    if (!entry.isFile() || path.basename(at) !== 'pre-commit') {
      return 'init only writes a file named pre-commit';
    }
    if (!realGitDirs.some((dir) => isWithin(dir, at))) {
      for (let dir = path.dirname(at); dir !== realRoot && isWithin(realRoot, dir); dir = path.dirname(dir)) {
        if (path.basename(dir).toLowerCase() === '.git' || existsSync(path.join(dir, '.git'))) {
          return 'it is inside another repository or git directory';
        }
      }
    }
    const listed = gitOutput(realRoot, ['ls-files', '--', `:(literal)${path.relative(realRoot, at)}`], env);
    return listed === null || listed.length > 0 ? 'git tracks it' : null;
  };
  // ISSUE 236, ACCEPTANCE D. pre-commit in git's default hooks directory is
  // the hook init wrote before core.hooksPath was set (husky 9 setting
  // .husky/_ is the common case). It counts as init's own hook a third way,
  // for DELETION ONLY, and only when every one of these holds; otherwise
  // the entry is refused as before:
  //  - core.hooksPath is set now and is not that directory;
  //  - no hook was adopted (adopted is null), since adopted content is never
  //    restored there: the manifest is untracked and forgeable, and writing
  //    its content into a hooks directory git may run is the restore that
  //    PR 232 closed;
  //  - this is not a linked worktree and extensions.worktreeConfig is not
  //    set, and the core.hooksPath git uses comes from the repository's own
  //    config file or a global config file itself (hooksPathFromOwnConfig).
  //    With per-worktree or conditional config, or a value from an include,
  //    the default hooks directory can be the live hook of another
  //    checkout, and a forged manifest got it deleted;
  //  - the entry sits and resolves there (both spellings), is a regular
  //    file or nothing at all, and what it resolves to is not tracked (a
  //    .git/hooks linked to a tracked directory) or, outside the working
  //    tree, is in the common git directory.
  // The marker and digest rules below still decide whether it is removed.
  const formerDefaultHook = ((): { real: string; at: string } | null => {
    if (
      manifest.adopted !== null ||
      !location.hooks.configured ||
      location.hooks.isDefault ||
      location.hooks.linked ||
      // linked is false when git did not give both directories, so they
      // are tested here too.
      gitDirRaw === null ||
      commonDir === null ||
      defaultHooksDir === null ||
      !gitConfigUnset(options.cwd, 'extensions.worktreeConfig', env) ||
      !hooksPathFromOwnConfig(options.cwd, root, commonDir, env)
    ) {
      return null;
    }
    const hookPath = path.join(defaultHooksDir, 'pre-commit');
    const real = resolveThroughLinks(hookPath);
    const at = located(hookPath);
    if (real === null || at === null) {
      return null;
    }
    let entry;
    try {
      entry = lstatSync(at);
    } catch {
      entry = undefined;
    }
    if (entry !== undefined && !entry.isFile()) {
      return null;
    }
    if (isWithin(realRoot, real)) {
      const listed = gitOutput(realRoot, ['ls-files', '--', `:(literal)${path.relative(realRoot, real)}`], env);
      if (listed === null || listed.length > 0) {
        return null;
      }
    } else if (!isWithin(realOrResolved(commonDir), real)) {
      return null;
    }
    return { real, at };
  })();
  // Why no one-run command may be printed for a refused hook entry, or null
  // when one may (issue 236). Never for git's default hooks directory: every
  // checkout of this repository without a core.hooksPath of its own runs
  // the hook there, and the printed command, run from a checkout where
  // acceptance D was refused for one of the reasons below, deleted a linked
  // worktree's live hook. Nor, for any directory, while one of those
  // reasons holds: a linked worktree, extensions.worktreeConfig, or a
  // core.hooksPath from anywhere but the repository config or a global
  // config file itself. Each can make the hooks directory differ from one
  // checkout or one run to another.
  const oneRunRisk = (dir: string): string | null => {
    if (defaultHooksDir !== null && realOrResolved(dir) === realOrResolved(defaultHooksDir)) {
      return (
        "it is in git's default hooks directory, which every checkout of this repository without a " +
        'core.hooksPath of its own runs'
      );
    }
    if (gitDirRaw === null || commonDir === null || location.hooks.linked) {
      return (
        'this is a linked worktree, or git did not say where its git directory is, so that directory ' +
        'can be the one another checkout of this repository runs'
      );
    }
    if (!gitConfigUnset(options.cwd, 'extensions.worktreeConfig', env)) {
      return (
        'extensions.worktreeConfig is set, so each checkout of this repository can have a core.hooksPath ' +
        'of its own, and that directory can be the one another checkout runs'
      );
    }
    if (
      !gitConfigUnset(options.cwd, 'core.hooksPath', env) &&
      !hooksPathFromOwnConfig(options.cwd, root, commonDir, env)
    ) {
      return (
        'core.hooksPath comes from somewhere other than the repository config or a global config file ' +
        'itself (an included file, a worktree config, the system file, the command line or the ' +
        'environment), so the hooks directory can differ from one checkout or one run to another'
      );
    }
    return null;
  };
  // The core.hooksPath value for one run of revert that would find a
  // refused hook entry where init wrote it (issue 236): its directory,
  // when that is in the working tree outside every git directory (relative
  // to the root, as core.hooksPath reads it). `printable` only when the
  // value is plain enough to print as a command for any POSIX sh: letters,
  // digits, `_`, `.`, `/` and `-`, not starting with `-`. `risk` is why no
  // route through core.hooksPath is offered at all (oneRunRisk); it is
  // always set for git's default hooks directory. Null when the entry is
  // in neither place, so no such route is offered. Asked only of an entry
  // notInitsHook passed.
  const formerHooksPath = (candidate: string): FormerHooksDir | null => {
    const at = located(candidate);
    if (at === null) {
      return null;
    }
    const dir = path.dirname(at);
    let value: string;
    if (defaultHooksDir !== null && realOrResolved(dir) === realOrResolved(defaultHooksDir)) {
      value = realOrResolved(defaultHooksDir);
    } else if (isWithin(realRoot, dir) && !realGitDirs.some((gitDir) => isWithin(gitDir, dir))) {
      value = path.relative(realRoot, dir).split(path.sep).join('/') || '.';
    } else {
      return null;
    }
    return {
      value,
      printable: /^[A-Za-z0-9_./-]+$/.test(value) && !value.startsWith('-'),
      risk: oneRunRisk(dir),
    };
  };
  const oneRunRoute =
    'through the environment (GIT_CONFIG_COUNT=1, GIT_CONFIG_KEY_0=core.hooksPath and GIT_CONFIG_VALUE_0 ' +
    'set to that directory, git 2.31 or later), which changes no git config';
  const readAdoptedFirst = (): string =>
    `read adopted.content in ${MANIFEST_RELATIVE_PATH} first: a revert writes it into the hooks ` +
    'directory as an executable hook, and anyone who can write in this checkout can change the manifest. ';
  for (const file of manifest.files) {
    // A hook entry by both spellings as well: it must resolve to an own hook
    // AND sit where that hook sits. Judged by the target alone, another link
    // in the hooks directory pointing at the hook passed, and revert removed
    // that link, said it was done, and left the hook in place.
    const at = located(file.path);
    const real = resolveThroughLinks(path.resolve(root, file.path));
    if (
      file.kind === 'hook' &&
      at !== null &&
      (ownHooks.some((own) => own.at === at && own.real === real) ||
        (formerDefaultHook !== null && formerDefaultHook.at === at && formerDefaultHook.real === real))
    ) {
      continue;
    }
    if (file.kind !== 'hook' && atOwnHook(file.path)) {
      conflicts.push({
        path: relative(path.resolve(root, file.path)),
        reason: 'manifest-entry-at-hook-path',
        guidance:
          `${file.path} is recorded in ${MANIFEST_RELATIVE_PATH} as a ${file.kind} file, but it is ` +
          "the path of init's own hook, so nothing was written or removed. Repair or delete the " +
          'manifest by hand.',
      });
      continue;
    }
    if (file.kind === 'hook') {
      const notInits = notInitsHook(file.path);
      const keepAdopted =
        manifest.adopted === null
          ? ''
          : `The manifest holds the only copy of ${manifest.adopted.product}'s own hook that ` +
            'init adopted. ';
      const copyFirst = 'copy that hook out of adopted.content first, then repair or delete the manifest.';
      conflicts.push({
        path: relative(path.resolve(root, file.path)),
        reason: 'manifest-hook-path-not-hook',
        guidance:
          `${file.path} is recorded in ${MANIFEST_RELATIVE_PATH} as the hook, but it is not a hook ` +
          `path init computes for this repository (that is ${relative(location.hookPath)} now), ` +
          'so nothing was written or removed. ' +
          (notInits !== null
            ? `It does not name a hook init could have written (${notInits}), so leave ` +
              `${file.path} alone. ` +
              (manifest.adopted === null
                ? `Repair or delete the manifest by hand (${POLICY_FILE_NAME} is left behind for ` +
                  'you to remove too).'
                : `${keepAdopted}So ${copyFirst}`)
            : 'core.hooksPath, or the husky setup, may have changed since init. ' +
              (manifest.adopted === null
                ? hookEntryWaysOut(file.path, formerHooksPath(file.path))
                : `If so, ${readAdoptedFirst()}Then run --revert once with core.hooksPath set to ` +
                  `where init wrote the hook, ${oneRunRoute}; that restores the adopted hook. ` +
                  `${keepAdopted}If you cannot, ${copyFirst}`)),
      });
      continue;
    }
    if (
      real === null ||
      at === null ||
      guarded.some((dir) => isWithin(dir, real) || isWithin(dir, at))
    ) {
      conflicts.push({
        path: relative(path.resolve(root, file.path)),
        reason: 'manifest-path-in-git-directory',
        guidance:
          `${file.path} is recorded in ${MANIFEST_RELATIVE_PATH} but sits or resolves inside the git ` +
          'directory or the hooks directory, and it is not the hook init writes, so nothing was ' +
          'written or removed. Repair or delete the manifest by hand.',
      });
    }
  }
  const restoreTo = manifest.adopted === null ? null : ownHookFor(manifest.adopted.path);
  if (manifest.adopted !== null && restoreTo === null) {
    conflicts.push({
      path: relative(path.resolve(root, manifest.adopted.path)),
      reason: 'manifest-adopted-path-not-hook',
      guidance:
        `adopted.path in ${MANIFEST_RELATIVE_PATH} is ${manifest.adopted.path}, which is not the ` +
        `hook init writes in this repository (${relative(location.hookPath)}), so nothing was ` +
        'written or removed. Adopted content is only ever restored to that hook, and the ' +
        'manifest holds the only copy of it. If core.hooksPath or the husky setup changed since ' +
        `init, ${readAdoptedFirst()}Then run --revert once with core.hooksPath set to where init ` +
        `wrote the hook, ${oneRunRoute}; that restores it. If you cannot, copy that hook out of ` +
        'adopted.content first, then repair or delete the manifest.',
    });
  }
  if (conflicts.length > 0) {
    return { ok: false, actions, conflicts, dryRun };
  }

  // Classify first, act second. Deciding as it goes is what let the old
  // version remove the policy file before discovering it could not remove
  // the hook.
  //
  // A recorded hook without the marker init writes into every hook is
  // 'foreign': not init's, whatever its digest, so a manifest that knows the
  // digest of somebody's own hook cannot get it deleted, with or without
  // --force.
  type State = 'gone' | 'match' | 'changed' | 'foreign' | 'occupied';
  //
  // Every recorded path is read, removed and tested against the repository
  // root, the same root every check above resolved it against, never against
  // the directory revert happened to be run from.
  const atRoot = (file: ManifestFile): string => path.resolve(root, file.path);
  const entryStat = (target: string) => {
    try {
      return lstatSync(target);
    } catch {
      return undefined;
    }
  };
  const planned = manifest.files.map((file) => {
    const target = atRoot(file);
    const entry = file.kind === 'hook' ? entryStat(target) : undefined;
    const current = entry?.isDirectory() ? undefined : readIfExists(target);
    const state: State =
      current === undefined
        ? (entry === undefined ? 'gone' : 'occupied')
        : file.kind === 'hook' && !current.includes(MANAGED_HOOK_MARKER)
          ? 'foreign'
          : sha256(current) === file.sha256
            ? 'match'
            : 'changed';
    return { file, state };
  });

  const blockedHook = planned.find(
    (entry) => entry.file.kind === 'hook' && entry.state === 'changed'
  );

  if (blockedHook !== undefined && !force) {
    const rel = relative(atRoot(blockedHook.file));
    conflicts.push({
      path: rel,
      reason: 'changed-since-init',
      guidance:
        `${rel} has changed since init wrote it, so nothing was removed. Removing the policy ` +
        'file while this hook stays in place would leave it running the umbrella with nothing ' +
        `to read, and every commit would be refused. Re-run with --force to remove ${rel} anyway ` +
        '(any adopted hook is restored), or delete it by hand and re-run.',
    });
    for (const entry of planned) {
      actions.push({
        kind: 'skip',
        path: relative(atRoot(entry.file)),
        detail: entry.state === 'changed' ? 'changed since init, left alone' : 'left alone',
      });
    }
    return { ok: false, actions, conflicts, dryRun };
  }

  const remaining: ManifestFile[] = [];
  // What this run removes, so a dry run can tell whether the manifest's
  // directory would be empty: with core.hooksPath at .guardrails, the hook
  // shares it with the manifest.
  const removedPaths = new Set<string>();

  for (const { file, state } of planned) {
    const rel = relative(atRoot(file));
    if (state === 'gone') {
      actions.push({ kind: 'skip', path: rel, detail: 'already gone' });
      continue;
    }
    // Something without the marker is at the recorded hook path: another
    // tool wrote its own hook there since init (lefthook, the pre-commit
    // framework). It is not ours, so it is left alone, with or without
    // --force, and nothing is restored over it; the rest of the revert goes
    // on. The entry is carried forward below while an adopted hook waits
    // to be restored, so a re-run after the file is moved aside reads it as
    // gone and restores.
    if (state === 'foreign') {
      actions.push({
        kind: 'skip',
        path: rel,
        detail: 'not a hook conductor wrote (no managed marker), left alone',
      });
      continue;
    }
    if (state === 'occupied') {
      actions.push({ kind: 'skip', path: rel, detail: 'not a readable hook file, left alone' });
      continue;
    }
    if (state === 'changed' && !force) {
      actions.push({ kind: 'skip', path: rel, detail: 'changed since init, left alone' });
      conflicts.push({
        path: rel,
        reason: 'changed-since-init',
        guidance: `${rel} has changed since init wrote it and was left alone. Re-run with --force to remove it anyway.`,
      });
      remaining.push(file);
      continue;
    }
    if (!dryRun) {
      rmSync(atRoot(file), { force: true });
    }
    removedPaths.add(located(file.path) ?? atRoot(file));
    actions.push({
      kind: 'remove',
      path: rel,
      detail: state === 'changed' ? 'removed (--force, it had changed)' : 'removed',
    });
  }

  // Only restore an adopted hook once the umbrella hook that replaced it is
  // actually gone. Putting the old hook back next to a hook the user has
  // since edited would give them two at one path, and the edit they asked to
  // keep is the one that gets written over.
  //
  // Read off the world rather than off a flag raised while removing. This
  // used to be a `hookRemoved` boolean, and every path that reached here with
  // a hook in the manifest had already set it, because a hook that changed
  // with no --force returns at the changed-hook check far above. So the flag
  // said what this pass INTENDED and the early return was what actually held
  // the rule, which meant a refactor that flattened that return would satisfy
  // the flag and restore a hook next to a surviving one. existsSync says what
  // is there, which is the thing the rule is about.
  const recordedHooks = planned.filter((entry) => entry.file.kind === 'hook');
  const umbrellaHookGone =
    recordedHooks.length > 0 &&
    recordedHooks.every((entry) =>
      // A dry run left the hook on disk, so existsSync would say it is still
      // there and the restore would be mispredicted. Ask the plan instead:
      // every recorded hook that reached this point is either already gone or
      // slated for removal, because a changed hook with no --force returns at
      // the blocked-hook check far above, so by here a 'changed' state means
      // --force is on.
      dryRun
        ? entry.state === 'gone' || entry.state === 'match' || (entry.state === 'changed' && force)
        : !existsSync(atRoot(entry.file))
    );

  // And only into an empty place: whatever is at the hook path at this
  // moment is never written over, with or without --force. A dry run asks
  // the plan, since it removed nothing: the place is empty if nothing is
  // there now, or what is there is a recorded entry slated for removal.
  let adopted = manifest.adopted;
  const blockingEntry = recordedHooks.find(
    (entry) => entry.state === 'foreign' || entry.state === 'occupied'
  );
  if (adopted !== null && restoreTo !== null && umbrellaHookGone) {
    const occupied = (): boolean => {
      if (entryStat(restoreTo) === undefined) {
        return false;
      }
      if (!dryRun) {
        return true;
      }
      // By where the entry sits, not where it resolves: removing a link
      // elsewhere that points at the restore target frees nothing there.
      const restoreAt = located(restoreTo);
      return !planned.some(
        (entry) =>
          restoreAt !== null &&
          located(entry.file.path) === restoreAt &&
          (entry.state === 'match' || (entry.state === 'changed' && force))
      );
    };
    if (occupied()) {
      const rel = relative(restoreTo);
      conflicts.push({
        path: rel,
        reason: 'adopted-restore-blocked',
        guidance:
          `Something is at ${rel}, so ${adopted.product}'s own hook was not restored over it. Its ` +
          `content stays in ${MANIFEST_RELATIVE_PATH}; move ${rel} aside and re-run.`,
      });
    } else {
      // To the computed hook path, never to the path the manifest spells:
      // the check above proved the two resolve to the same file, and this
      // keeps the write from depending on that check staying where it is.
      if (!dryRun) {
        mkdirSync(path.dirname(restoreTo), { recursive: true });
        // Exclusive create, and the mode set through the descriptor just
        // opened, so neither step can land on something put at the path
        // in between. writeFileSync on the descriptor loops over short
        // writes. A failure after the create removes the file this call
        // created, so a failed restore leaves no empty executable hook.
        //
        // The mode init recorded, so a 0775 hook keeps group write, made
        // executable as it always was and never world-writable (the manifest
        // is untrusted input). A manifest from before init recorded a mode,
        // or one recording something else, restores 0755 as it always did.
        const recorded = adopted.mode;
        const mode =
          typeof recorded === 'number' && Number.isInteger(recorded) && recorded >= 0 && recorded <= 0o777
            ? (recorded | 0o755) & ~0o002
            : 0o755;
        const fd = openSync(restoreTo, 'wx', mode);
        try {
          fchmodSync(fd, mode);
          writeFileSync(fd, adopted.content, 'utf8');
        } catch (error) {
          closeSync(fd);
          unlinkSync(restoreTo);
          throw error;
        }
        closeSync(fd);
      }
      removedPaths.delete(located(restoreTo) ?? restoreTo);
      actions.push({
        kind: 'restore',
        path: relative(restoreTo),
        detail: `restored ${adopted.product}'s own hook`,
      });
      adopted = null;
    }
  } else if (adopted !== null && blockingEntry !== undefined) {
    const rel = relative(atRoot(blockingEntry.file));
    const obstruction = blockingEntry.state === 'foreign'
      ? `${rel} holds a hook conductor did not write`
      : `Something is at ${rel}`;
    conflicts.push({
      path: rel,
      reason: 'adopted-restore-blocked',
      guidance:
        `${obstruction}, so ${adopted.product}'s own hook was not ` +
        `restored over it. Its content stays in ${MANIFEST_RELATIVE_PATH}; move ${rel} aside and re-run.`,
    });
  }

  // A restore that did not happen keeps every recorded hook entry with the
  // adopted content. Without them the kept manifest has no hook to find
  // gone on a re-run, so moving the blocking file aside and re-running would
  // restore nothing and say nothing, and the original hook would live only
  // inside the manifest. An entry already kept (changed, no --force) is not
  // added twice.
  if (adopted !== null) {
    for (const entry of planned) {
      if (entry.file.kind === 'hook' && !remaining.includes(entry.file)) {
        remaining.push(entry.file);
      }
    }
  }

  if (remaining.length === 0 && adopted === null) {
    if (!dryRun) {
      rmSync(manifestPath, { force: true });
    }
    actions.push({ kind: 'remove', path: MANIFEST_RELATIVE_PATH, detail: 'removed' });
    const manifestDir = path.dirname(MANIFEST_RELATIVE_PATH);
    const dirWouldBeEmpty = (): boolean =>
      readdirSync(path.dirname(manifestPath)).every((entry) => {
        const inside = path.join(path.dirname(manifestPath), entry);
        return inside === manifestPath || removedPaths.has(located(inside) ?? inside);
      });
    if (dryRun) {
      // A dry run cannot rmdir to find out whether the directory would be
      // empty, so it looks: with the manifest gone, is anything else left?
      actions.push(
        dirWouldBeEmpty()
          ? { kind: 'remove', path: manifestDir, detail: 'removed, it was empty' }
          : {
              kind: 'skip',
              path: manifestDir,
              detail: 'kept: it holds something else, which is not ours to remove',
            }
      );
    } else {
      try {
        // rmdirSync, not rmSync: rmSync on a directory without recursive: true
        // throws before it removes anything, so this swallowed its own error
        // every time and left an empty .guardrails behind after a revert that
        // said it had removed everything. rmdirSync removes an empty directory
        // and refuses a non-empty one, which is exactly the rule wanted here.
        rmdirSync(path.dirname(manifestPath));
        actions.push({ kind: 'remove', path: manifestDir, detail: 'removed, it was empty' });
      } catch {
        // The directory holds something else, so it stays. Reported rather
        // than passed over: a directory this tool created and then left
        // behind, with nothing said about it, reads as something revert
        // forgot rather than as something it decided.
        actions.push({
          kind: 'skip',
          path: manifestDir,
          detail: 'kept: it holds something else, which is not ours to remove',
        });
      }
    }
    return { ok: true, actions, conflicts, dryRun };
  }

  // Something is left, so the manifest stays and keeps describing it.
  if (!dryRun) {
    writeManifestFile(
      manifestPath,
      `${JSON.stringify({ ...manifest, files: remaining, adopted }, null, 2)}\n`
    );
  }
  actions.push({
    kind: 'skip',
    path: MANIFEST_RELATIVE_PATH,
    detail: 'kept: it still records what was left behind',
  });
  return { ok: false, actions, conflicts, dryRun };
}

/**
 * A run whose hook was refused and whose policy file was not (issue 206):
 * what was written, then what was refused and why, in that order, so the
 * refusal never reads as "nothing was written" and the files never read as
 * a success.
 */
function renderHookRefused(result: InitResult): string {
  const wrote = result.actions.some((action) => action.kind !== 'skip');
  const lines: string[] = [
    !wrote
      ? `conductor init${result.dryRun ? ' (dry run)' : ''}: the pre-commit hook ${
          result.dryRun ? 'would be' : 'was'
        } refused; nothing else needed writing.`
      : result.dryRun
        ? 'conductor init (dry run): would write everything except the pre-commit hook, which would be refused.'
        : 'conductor init: wrote everything except the pre-commit hook, which was refused.',
  ];
  for (const action of result.actions) {
    const verb = action.kind === 'skip' ? 'skip' : result.dryRun ? 'would write' : 'wrote';
    lines.push(`  ${verb} ${action.path} (${action.detail})`);
  }
  for (const conflict of result.conflicts) {
    lines.push(`  ${result.dryRun ? 'would refuse' : 'refused'} ${conflict.path} (${conflict.reason})`);
    lines.push(`    ${conflict.guidance}`);
  }
  lines.push(...(result.notes ?? []));
  lines.push(
    result.dryRun
      ? 'No pre-commit hook was written, and nothing else: this was a dry run. Without --dry-run the hook ' +
          'is refused the same way and the command exits 2.'
      : `No pre-commit hook was written, ${
          result.hookRefusal?.hookInPlace === true
            ? 'and the one already there was not changed'
            : 'so no gate runs at commit time yet'
        }; each refused entry above says what to do about it. ${POLICY_FILE_NAME} ${
          result.hookRefusal?.policyParses === false
            ? 'does not parse, so "conductor run" exits 2 until it is fixed.'
            : 'is in place and "conductor run" reads it.'
        } This command exits 2 because the hook it was asked for was refused.`
  );
  return lines.join('\n');
}

export function renderInitHuman(result: InitResult): string {
  const lines: string[] = [];

  if (result.hookRefused === true) {
    return renderHookRefused(result);
  }

  if (result.conflicts.length > 0) {
    lines.push('conductor init: nothing was written.');
    for (const conflict of result.conflicts) {
      lines.push(`  ${conflict.path} (${conflict.reason})`);
      lines.push(`    ${conflict.guidance}`);
    }
    return lines.join('\n');
  }

  if (result.alreadyInstalled) {
    lines.push('conductor init: already installed; nothing to do.');
  } else {
    lines.push(
      result.dryRun ? 'conductor init (dry run): would write' : 'conductor init: wrote'
    );
  }
  for (const action of result.actions) {
    const verb = action.kind === 'skip' ? 'skip' : result.dryRun ? 'would write' : 'wrote';
    lines.push(`  ${verb} ${action.path} (${action.detail})`);
  }
  // One line per external gate init enabled from this machine's PATH (N6).
  lines.push(...(result.notes ?? []));
  // Issue 215: which program the hook runs, so a reader knows whether a
  // commit still depends on the PATH of the shell that makes it.
  if (result.hookRuntime?.recorded === true) {
    lines.push(
      `The hook runs ${result.hookRuntime.entry} with the node at ${result.hookRuntime.node}, recorded on this ` +
        'machine, so it does not depend on PATH; re-run "conductor init --hook" after moving either.'
    );
    if (result.hookRuntime.commandDir !== null) {
      lines.push(
        `A gate not found on PATH is looked for last in ${result.hookRuntime.commandDir}, the directory of the ` +
          'conductor command that ran this init.'
      );
    } else if (result.hookRuntime.commandDirRefused !== undefined) {
      // Issue 247: say why the directory of the command was left out, since
      // the only sign otherwise is a gate reported binary-missing at commit.
      const { dir, writable, owner } = result.hookRuntime.commandDirRefused;
      const where = writable === dir ? dir : `${writable}, above ${dir},`;
      const why =
        `The directory of the conductor command that ran this init, ${dir}, was not recorded: ${where} is ` +
        'writable by a group or by others, so another account could put a program the hook would run there. ' +
        'A gate installed only there is reported binary-missing from a shell whose PATH lacks it. ';
      lines.push(
        owner === 'you'
          ? `${why}Either remove group and other write from ${writable} (chmod go-w ${displayWord(writable)}) and ` +
              `re-run "conductor init --hook", or put ${dir} on the PATH of the shell that makes the commit.`
          : `${why}${writable} is owned by root, so put ${dir} on the PATH of the shell that makes the commit.`
      );
    }
    if (result.hookRuntime.binRefused !== undefined) {
      // Issue 255: the install a worktree with no node_modules of its own
      // falls back to, left out, and why.
      const { dir, ...refusal } = result.hookRuntime.binRefused;
      lines.push(
        `The install in this checkout, ${dir}, was not recorded, so a worktree with no node_modules/.bin of its own ` +
          `finds the gates on PATH only: ${recordedPathRefusalText('the install', dir, refusal, 'node_modules/.bin')}.`
      );
    }
    if (result.hookRuntime.binUnreadable !== undefined) {
      lines.push(
        `The install in this checkout, ${result.hookRuntime.binUnreadable}, was not recorded: the owner and mode of it ` +
          'or of a directory above it could not be read, so a worktree with no node_modules/.bin of its own finds the gates on PATH only.'
      );
    }
  } else if (result.hookRuntime?.recorded === false) {
    lines.push(
      `The hook finds conductor through node_modules/.bin and PATH, because the runtime was not recorded: ${result.hookRuntime.reason}.`
    );
  }
  if (result.hookRequested) {
    // Two different answers, and saying only the second one is wrong about
    // the hook this command just wrote. The pre-commit hook runs `conductor
    // run --staged --stage commit` with no --trust-base, and policyForRun
    // reads the working tree when trustBase is undefined, so the hook
    // honours this file on the very next commit. A pull request is the
    // opposite: it is judged by the base branch's own copy, never by the one
    // it is proposing, so the first pull request after adoption enforces
    // nothing. Into the default branch the Action passes --adoption-proposal
    // and that pull request is reported as a proposal, exit 0 (policyForRun
    // in src/cli.ts and the README's "What the first pull request reports");
    // into any other branch it is refused as could-not-run. Said
    // once, here, at the point of use, rather than left for somebody to
    // discover from their first pull request.
    lines.push(
      `Note: the pre-commit hook uses ${POLICY_FILE_NAME} from your working tree right away. ` +
        'On a pull request conductor reads it from the base branch instead, so nothing is enforced ' +
        'on a pull request until this file is merged there: the Action reports the first pull request ' +
        'that adds it to the default branch as a proposal, and one into any other branch as could-not-run.'
    );
  } else {
    // The line #48 exists for: .git/hooks is never part of a clone, so
    // saying nothing here leaves a second contributor to discover the gap
    // from a commit nothing ever checked. Printed on every run that did not
    // ask for a hook, including one where a hook from an earlier --hook run
    // is still sitting on disk untouched, because that hook still is not
    // what THIS run did.
    lines.push(
      'No pre-commit hook was written: conductor init only writes one when --hook is given. ' +
        'Run "conductor init --hook" to add it on this machine. .git/hooks is never part of a ' +
        'clone, so a second clone or a teammate\'s checkout needs its own "conductor init ' +
        '--hook" too; the manifest this writes is per machine.'
    );
  }
  return lines.join('\n');
}

export function renderRevertHuman(result: RevertResult): string {
  const removed = result.actions.filter((action) => action.kind === 'remove').length;
  const lines: string[] = [
    removed === 0
      ? 'conductor init --revert: nothing was removed.'
      : 'conductor init --revert: partly done, see below.',
  ];

  if (result.ok) {
    lines[0] = 'conductor init --revert:';
  }

  if (result.dryRun) {
    // Every action here is what a real revert WOULD do, so the header and the
    // verbs say so, and the summary above is rewritten: nothing was removed
    // because nothing is ever removed on a dry run.
    lines[0] =
      removed === 0
        ? 'conductor init --revert (dry run): would remove nothing.'
        : 'conductor init --revert (dry run): would change the files below, and write nothing now.';
  }

  for (const action of result.actions) {
    const verb = result.dryRun && action.kind !== 'skip' ? `would ${action.kind}` : action.kind;
    lines.push(`  ${verb} ${action.path} (${action.detail})`);
  }

  // The conflicts go LAST rather than first, so the thing the user has to
  // act on is the last line on their terminal rather than scrolled off the
  // top behind a list of what did work.
  for (const conflict of result.conflicts) {
    lines.push('', `  ${conflict.path} (${conflict.reason})`, `    ${conflict.guidance}`);
  }
  return lines.join('\n');
}
