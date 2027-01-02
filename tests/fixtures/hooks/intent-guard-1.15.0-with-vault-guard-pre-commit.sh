#!/usr/bin/env bash
# conductor-managed-pre-commit
# Installed by: intent-guard hook install
# Blocks the commit when no frozen Intent Contract exists or staged changes
# drift past a blocking threshold. Bypass one commit with: git commit --no-verify
#
# Fail-closed: a gate whose binary is missing exits 127, it is never skipped.
# Every gate runs even after an earlier one fails, and every gate's exit code
# is printed below. The hook exits with the FIRST non-zero code it saw, so a
# later gate cannot overwrite an earlier gate's code (exit 2 'could not
# complete' means something different from exit 1 'policy violation').

# No -e on purpose: every gate's exit code is captured and composed by hand,
# and -e would abort the run at the first failing gate.
set -uo pipefail

status=0

record() {
  # record <gate name> <exit code>
  if [ "$2" -ne 0 ]; then
    echo "pre-commit: $1 exited $2" >&2
    if [ "$status" -eq 0 ]; then
      status="$2"
    fi
  fi
}

run_intent_guard() {
  if command -v intent-guard-check >/dev/null 2>&1; then
    intent-guard-check --project . --staged
  elif command -v intent-guard >/dev/null 2>&1; then
    intent-guard check --project . --staged
  elif command -v npx >/dev/null 2>&1; then
    npx --no-install intent-guard check --project . --staged
  else
    echo "pre-commit: intent-guard not found on PATH; refusing the commit. Install @vaultcompass/intent-guard, or bypass once with git commit --no-verify." >&2
    return 127
  fi
}

run_intent_guard
record "intent-guard" "$?"

run_vault_guard() {
  if command -v vault-guard >/dev/null 2>&1; then
    vault-guard scan --staged
  elif command -v npx >/dev/null 2>&1; then
    npx --no-install vault-guard scan --staged
  else
    echo "pre-commit: vault-guard not found on PATH; refusing the commit. Install vault-guard, or bypass once with git commit --no-verify." >&2
    return 127
  fi
}

run_vault_guard
record "vault-guard" "$?"

exit "$status"
