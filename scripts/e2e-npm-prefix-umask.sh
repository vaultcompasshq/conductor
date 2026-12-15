#!/usr/bin/env bash
# End-to-end check for issue 247, run by the e2e-npm-prefix-umask job in
# .github/workflows/ci.yml on an ubuntu-24.04 runner.
#
# The case: Ubuntu's login umask 0002, an npm global install into a custom
# prefix in the home directory (so the prefix's bin directory is
# group-writable by the user's private group), "conductor init --hook", then a
# commit from a shell whose PATH lacks that bin directory.
#
# Cases, in order:
#  1. this checkout, packed and installed into a fresh prefix with the three
#     gates: init must record hookRuntime.commandDir as the prefix bin
#     directory, and the commit must run dep-guard and vault-guard (exit 0,
#     nothing binary-missing). init is run with a copy of the job's node in a
#     0755 directory in the home directory, since the hook refuses a node
#     under the runner's world-writable tool cache at every commit (issue
#     242);
#  1b. the same install with the tool-cache node recorded: the hook must say
#     that node is not used, naming a directory above it that is writable by
#     everyone without the sticky bit, and the commit must be blocked;
#  2. control: released @vaultcompass/conductor@1.2.0 the same way, into a
#     second fresh prefix: commandDir must be null, the hook must report the
#     gates binary-missing and exit 2, and the commit must be blocked (the
#     bug as reported; git itself exits 1 for any failing hook);
#  3. only with E2E_247_SHARED_GROUP=1 (it needs passwordless sudo and edits
#     /etc/group): another account is added to the user's primary group, so
#     the group is no longer private, and init from case 1's prefix must leave
#     commandDir null and say why (hookRuntime.commandDirRefused, and the
#     chmod go-w advice in the text output). The account is removed again on
#     exit.
#
# It changes the user's npm configuration and installs into the home
# directory, so it refuses to run outside GitHub Actions unless
# E2E_247_ALLOW_LOCAL=1 is set.
set -euo pipefail

CONTROL_VERSION=1.2.0
DEP_GUARD_VERSION=0.22.2
VAULT_GUARD_VERSION=1.15.1
INTENT_GUARD_VERSION=1.12.0
GATES=(
  "@vaultcompass/dep-guard@${DEP_GUARD_VERSION}"
  "@vaultcompass/vault-guard@${VAULT_GUARD_VERSION}"
  "@vaultcompass/intent-guard@${INTENT_GUARD_VERSION}"
)

if [ "${GITHUB_ACTIONS:-}" != "true" ] && [ "${E2E_247_ALLOW_LOCAL:-}" != "1" ]; then
  echo "This script runs npm config set prefix and installs into the home directory." >&2
  echo "It runs in GitHub Actions; set E2E_247_ALLOW_LOCAL=1 to run it elsewhere." >&2
  exit 1
fi

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/e2e-247.XXXXXX")
# The prefixes go directly in the home directory, as in the report
# (mkdir ~/.npm-global under the login umask), so every ancestor of the bin
# directory is the home directory and up, not a mktemp directory.
PREFIX_MAIN="$HOME/.npm-global-e2e-247"
PREFIX_CONTROL="$HOME/.npm-global-e2e-247-control"

section() { printf '\n==== %s\n' "$*"; }
pass() { printf 'PASS: %s\n' "$*"; }
fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

# One field of the init --json output, as a string ("null" for null, "absent"
# when the key is not there).
json_field() {
  node -e '
    const fs = require("fs");
    let value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    for (const key of process.argv[2].split(".")) {
      value = value === null || value === undefined ? undefined : value[key];
    }
    process.stdout.write(value === undefined ? "absent" : value === null ? "null" : String(value));
  ' "$1" "$2"
}

# A fresh git repository with one commit.
scratch_repo() {
  local repo=$1
  mkdir "$repo"
  git -C "$repo" init -q -b main
  git -C "$repo" config user.name "e2e 247"
  git -C "$repo" config user.email "e2e-247@example.invalid"
  git -C "$repo" config commit.gpgsign false
  printf 'seed\n' > "$repo/README.md"
  git -C "$repo" add README.md
  git -C "$repo" commit -q -m seed
}

# Make a fresh prefix, point npm at it, and install into it.
install_into_prefix() {
  local prefix=$1
  shift
  if [ -e "$prefix" ]; then
    fail "$prefix already exists; this check needs a fresh prefix"
  fi
  mkdir "$prefix"
  npm config set prefix "$prefix"
  echo "npm config get prefix: $(npm config get prefix)"
  npm install -g --no-audit --no-fund "$@"
  echo "ls -ld of the prefix and its bin directory:"
  ls -ld "$prefix" "$prefix/bin"
  local mode
  mode=$(stat -c '%A' "$prefix/bin")
  if [ "${mode:5:1}" != "w" ]; then
    fail "$prefix/bin is not group-writable ($mode); the case under test needs it to be"
  fi
  pass "$prefix/bin is group-writable ($mode, group $(stat -c '%G' "$prefix/bin"))"
}

# The gates must be reachable only through the prefix: not on the commit's
# PATH and not beside the node the hook records, which the hook also puts on
# PATH. Otherwise a passing commit would not show that commandDir was used.
assert_gates_only_in_prefix() {
  local bin=$1 node_dir gate dir
  node_dir=$(dirname "$(node -p 'require("fs").realpathSync(process.execPath)')")
  for gate in conductor dep-guard vault-guard intent-guard; do
    [ -x "$bin/$gate" ] || fail "$bin/$gate is missing after npm install -g"
    for dir in /usr/bin /bin "$node_dir" "$PRIVATE_NODE_DIR"; do
      if [ -e "$dir/$gate" ]; then
        fail "$dir/$gate exists, so the commit could find $gate without the recorded directory"
      fi
    done
  done
  pass "conductor and the three gates are in $bin and in none of /usr/bin, /bin, $node_dir, $PRIVATE_NODE_DIR"
}

# init --hook --json from the prefix's own conductor, run by its absolute path
# from a shell that has the prefix bin directory on PATH, as after
# "export PATH=~/.npm-global/bin:\$PATH". With a fourth argument, that node
# runs it (so it is the node init records); otherwise the conductor file's
# own "#!/usr/bin/env node" finds the job's node.
init_json() {
  local bin=$1 repo=$2 out=$3 node=${4:-} status=0
  if [ -n "$node" ]; then
    (cd "$repo" && PATH="$bin:$PATH" "$node" "$bin/conductor" init --hook --json) > "$out" || status=$?
  else
    (cd "$repo" && PATH="$bin:$PATH" "$bin/conductor" init --hook --json) > "$out" || status=$?
  fi
  echo "conductor init --hook --json exit code: $status"
  echo "hookRuntime: $(node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(JSON.stringify(r.hookRuntime))' "$out")"
  [ "$status" -eq 0 ] || fail "init --hook --json exited $status"
}

# A commit from a shell with nothing but HOME and PATH=/usr/bin:/bin, so the
# prefix bin directory and node are not on PATH. Prints the hook output and
# sets COMMIT_STATUS and COMMIT_OUTPUT.
commit_with_bare_path() {
  local repo=$1
  echo "Commit shell: env -i HOME=\$HOME PATH=/usr/bin:/bin"
  # shellcheck disable=SC2016 # expanded by the inner shell, on purpose
  env -i HOME="$HOME" PATH=/usr/bin:/bin sh -c '
    for name in git node conductor dep-guard vault-guard intent-guard; do
      found=$(command -v "$name") || found="(not found)"
      echo "  command -v $name: $found"
    done
  '
  if env -i HOME="$HOME" PATH=/usr/bin:/bin sh -c 'command -v conductor || command -v dep-guard || command -v vault-guard' >/dev/null; then
    fail "the commit shell finds conductor or a gate on its own PATH"
  fi
  printf 'e2e\n' > "$repo/e2e.txt"
  git -C "$repo" add -A
  # git commit exits 1 for any failing pre-commit hook, so the hook's own
  # exit code (2 for a gate that could not run) is read by running the hook
  # file itself first, from the same shell, on the same staged files.
  HOOK_STATUS=0
  (cd "$repo" && env -i HOME="$HOME" PATH=/usr/bin:/bin sh .git/hooks/pre-commit) >/dev/null 2>&1 || HOOK_STATUS=$?
  echo "pre-commit hook run directly, exit code: $HOOK_STATUS"
  COMMIT_STATUS=0
  COMMIT_OUTPUT=$(cd "$repo" && env -i HOME="$HOME" PATH=/usr/bin:/bin git commit -m "e2e 247" 2>&1) || COMMIT_STATUS=$?
  echo "---- hook output (git commit stdout and stderr) ----"
  printf '%s\n' "$COMMIT_OUTPUT"
  echo "---- end of hook output ----"
  echo "git commit exit code: $COMMIT_STATUS"
}

# Fails when $1 or a directory above it is a symbolic link, is owned by a
# user other than this one or root, or is writable by everyone without the
# sticky bit: the rule the hook applies to each recorded path at every commit
# (issue 242). Prints each entry with ls -ld.
assert_chain_passes_hook_rule() {
  local p=$1 me
  me=$(id -u)
  while :; do
    ls -ld "$p"
    [ -L "$p" ] && fail "$p is a symbolic link"
    local owner perm
    owner=$(stat -c '%u' "$p")
    perm=$(stat -c '%A' "$p")
    [ "$owner" = "$me" ] || [ "$owner" = 0 ] || fail "$p is owned by uid $owner"
    if [ "${perm:8:1}" = "w" ] && [ "${perm:9:1}" != "t" ]; then
      fail "$p is writable by everyone without the sticky bit ($perm)"
    fi
    [ "$p" = / ] && break
    p=$(dirname "$p")
  done
  pass "$1 and every directory above it pass the hook's per-commit rule"
}

section "Account and umask"
echo "umask (as the job started): $(umask)"
id
getent group "$(id -gn)"
echo "home directory:"
ls -ld "$HOME"
umask 0002
echo "umask (from here on): $(umask)"
node --version
npm --version
git --version

# npm config set writes the user config; keep it in the work directory so the
# account's own ~/.npmrc is never touched.
export NPM_CONFIG_USERCONFIG="$WORK/npmrc"

# The runner's own node is in /opt/hostedtoolcache, whose directories (and
# /opt) are mode 0777 without the sticky bit, so since issue 242 the hook
# refuses it at every commit. Case 1 records a copy of it in a 0755 directory
# this user owns, in the home directory, the way a user's own node install
# (nvm, a tarball under ~) sits. Case 1b records the tool-cache node to show
# the refusal.
TOOLCACHE_NODE=$(node -p 'require("fs").realpathSync(process.execPath)')
PRIVATE_NODE_DIR="$HOME/.e2e-247-node"
PRIVATE_NODE="$PRIVATE_NODE_DIR/node"
[ -e "$PRIVATE_NODE_DIR" ] && fail "$PRIVATE_NODE_DIR already exists"
mkdir "$PRIVATE_NODE_DIR"
chmod 0755 "$PRIVATE_NODE_DIR"
cp "$TOOLCACHE_NODE" "$PRIVATE_NODE"
chmod 0755 "$PRIVATE_NODE"
echo "tool-cache node: $TOOLCACHE_NODE"
echo "private node copy: $PRIVATE_NODE ($("$PRIVATE_NODE" --version))"

section "Case 1: this checkout, packed and installed into $PREFIX_MAIN"
(cd "$REPO_DIR" && pnpm install --frozen-lockfile && pnpm build)
mkdir "$WORK/pack"
(cd "$REPO_DIR" && pnpm pack --pack-destination "$WORK/pack")
TARBALL=$(ls "$WORK"/pack/*.tgz)
echo "tarball: $TARBALL"
install_into_prefix "$PREFIX_MAIN" "$TARBALL" "${GATES[@]}"
MAIN_BIN=$(realpath "$PREFIX_MAIN/bin")
"$MAIN_BIN/conductor" --version
assert_gates_only_in_prefix "$MAIN_BIN"
assert_chain_passes_hook_rule "$MAIN_BIN"
assert_chain_passes_hook_rule "$PRIVATE_NODE"

scratch_repo "$WORK/repo-main"
init_json "$MAIN_BIN" "$WORK/repo-main" "$WORK/init-main.json" "$PRIVATE_NODE"
[ "$(json_field "$WORK/init-main.json" hookRuntime.node)" = "$PRIVATE_NODE" ] ||
  fail "init did not record the node copy $PRIVATE_NODE"
pass "main build recorded node = $PRIVATE_NODE"
assert_chain_passes_hook_rule "$(json_field "$WORK/init-main.json" hookRuntime.entry)"
MAIN_COMMAND_DIR=$(json_field "$WORK/init-main.json" hookRuntime.commandDir)
echo "main build hookRuntime.commandDir: $MAIN_COMMAND_DIR"
[ "$MAIN_COMMAND_DIR" = "$MAIN_BIN" ] || fail "commandDir is $MAIN_COMMAND_DIR, expected $MAIN_BIN"
pass "main build recorded commandDir = $MAIN_BIN"
grep -q "^conductor_command_dir='$MAIN_BIN'\$" "$WORK/repo-main/.git/hooks/pre-commit" ||
  fail "the hook file does not record conductor_command_dir='$MAIN_BIN'"
pass "the hook file records conductor_command_dir='$MAIN_BIN'"

commit_with_bare_path "$WORK/repo-main"
if printf '%s' "$COMMIT_OUTPUT" | grep -q 'binary-missing'; then
  fail "main build: the hook reports a gate binary-missing"
fi
[ "$HOOK_STATUS" -eq 0 ] || fail "main build: the hook exited $HOOK_STATUS, expected 0"
[ "$COMMIT_STATUS" -eq 0 ] || fail "main build: git commit exited $COMMIT_STATUS, expected 0"
for gate in dep-guard vault-guard; do
  printf '%s' "$COMMIT_OUTPUT" | grep -q "$gate" || fail "main build: the hook output does not mention $gate"
done
[ "$(git -C "$WORK/repo-main" rev-list --count HEAD)" -eq 2 ] || fail "main build: the commit was not made"
pass "main build: commit exit 0, dep-guard and vault-guard ran, nothing binary-missing"

section "Case 1b: the same install, with the runner's tool-cache node recorded"
scratch_repo "$WORK/repo-toolcache"
init_json "$MAIN_BIN" "$WORK/repo-toolcache" "$WORK/init-toolcache.json"
[ "$(json_field "$WORK/init-toolcache.json" hookRuntime.node)" = "$TOOLCACHE_NODE" ] ||
  fail "init did not record the tool-cache node $TOOLCACHE_NODE"
[ "$(json_field "$WORK/init-toolcache.json" hookRuntime.commandDir)" = "$MAIN_BIN" ] ||
  fail "tool-cache node: commandDir is not $MAIN_BIN"
pass "tool-cache node: init recorded node $TOOLCACHE_NODE and commandDir $MAIN_BIN"
commit_with_bare_path "$WORK/repo-toolcache"
REFUSED_LINE=$(printf '%s\n' "$COMMIT_OUTPUT" | grep -F "the node recorded at init, $TOOLCACHE_NODE, is not used: " | head -n 1) ||
  fail "tool-cache node: the hook does not say the recorded node is not used"
REFUSED_DIR=${REFUSED_LINE#*is not used: }
REFUSED_DIR=${REFUSED_DIR%% is a symbolic link*}
echo "directory the hook named: $REFUSED_DIR"
ls -ld "$REFUSED_DIR"
REFUSED_PERM=$(stat -c '%A' "$REFUSED_DIR")
if [ "${REFUSED_PERM:8:1}" != "w" ] || [ "${REFUSED_PERM:9:1}" = "t" ]; then
  fail "tool-cache node: the directory named, $REFUSED_DIR ($REFUSED_PERM), is not writable by everyone without the sticky bit"
fi
case "$TOOLCACHE_NODE" in
  "$REFUSED_DIR"/*) ;;
  *) fail "tool-cache node: $REFUSED_DIR is not above $TOOLCACHE_NODE" ;;
esac
[ "$HOOK_STATUS" -ne 0 ] || fail "tool-cache node: the hook exited 0"
[ "$COMMIT_STATUS" -ne 0 ] || fail "tool-cache node: git commit exited 0"
[ "$(git -C "$WORK/repo-toolcache" rev-list --count HEAD)" -eq 1 ] || fail "tool-cache node: the commit was made"
pass "tool-cache node: the hook names $REFUSED_DIR ($REFUSED_PERM) and does not use the node; hook exit $HOOK_STATUS, commit blocked"

section "Case 2 (control): @vaultcompass/conductor@$CONTROL_VERSION from npm into $PREFIX_CONTROL"
install_into_prefix "$PREFIX_CONTROL" "@vaultcompass/conductor@$CONTROL_VERSION" "${GATES[@]}"
CONTROL_BIN=$(realpath "$PREFIX_CONTROL/bin")
"$CONTROL_BIN/conductor" --version
assert_gates_only_in_prefix "$CONTROL_BIN"

scratch_repo "$WORK/repo-control"
init_json "$CONTROL_BIN" "$WORK/repo-control" "$WORK/init-control.json"
CONTROL_COMMAND_DIR=$(json_field "$WORK/init-control.json" hookRuntime.commandDir)
echo "$CONTROL_VERSION hookRuntime.commandDir: $CONTROL_COMMAND_DIR"
[ "$CONTROL_COMMAND_DIR" = "null" ] || fail "$CONTROL_VERSION recorded commandDir $CONTROL_COMMAND_DIR, expected null"
pass "$CONTROL_VERSION left commandDir null"

commit_with_bare_path "$WORK/repo-control"
[ "$HOOK_STATUS" -eq 2 ] || fail "$CONTROL_VERSION: the hook exited $HOOK_STATUS, expected 2"
[ "$COMMIT_STATUS" -ne 0 ] || fail "$CONTROL_VERSION: git commit exited 0, expected the hook to block it"
[ "$(git -C "$WORK/repo-control" rev-list --count HEAD)" -eq 1 ] || fail "$CONTROL_VERSION: the commit was made"
for gate in dep-guard vault-guard; do
  printf '%s\n' "$COMMIT_OUTPUT" | grep "$gate" | grep -q 'binary-missing' ||
    fail "$CONTROL_VERSION: the hook output does not report $gate binary-missing"
done
pass "$CONTROL_VERSION: hook exit 2, commit blocked (git exit $COMMIT_STATUS), dep-guard and vault-guard binary-missing (the bug as reported)"

if [ "${E2E_247_SHARED_GROUP:-}" = "1" ]; then
  GROUP=$(id -gn)
  section "Case 3: group $GROUP shared with another account"
  cleanup_group() { sudo gpasswd -d nobody "$GROUP" >/dev/null 2>&1 || true; }
  trap cleanup_group EXIT
  sudo gpasswd -a nobody "$GROUP"
  echo "getent group $GROUP (what init reads; no new login is needed):"
  getent group "$GROUP"

  scratch_repo "$WORK/repo-shared-json"
  init_json "$MAIN_BIN" "$WORK/repo-shared-json" "$WORK/init-shared.json" "$PRIVATE_NODE"
  SHARED_COMMAND_DIR=$(json_field "$WORK/init-shared.json" hookRuntime.commandDir)
  echo "shared group hookRuntime.commandDir: $SHARED_COMMAND_DIR"
  [ "$SHARED_COMMAND_DIR" = "null" ] || fail "shared group: commandDir is $SHARED_COMMAND_DIR, expected null"
  [ "$(json_field "$WORK/init-shared.json" hookRuntime.commandDirRefused.dir)" = "$MAIN_BIN" ] ||
    fail "shared group: commandDirRefused.dir is not $MAIN_BIN"
  [ "$(json_field "$WORK/init-shared.json" hookRuntime.commandDirRefused.writable)" = "$MAIN_BIN" ] ||
    fail "shared group: commandDirRefused.writable is not $MAIN_BIN"
  [ "$(json_field "$WORK/init-shared.json" hookRuntime.commandDirRefused.owner)" = "you" ] ||
    fail "shared group: commandDirRefused.owner is not you"
  pass "shared group: commandDir null, commandDirRefused names $MAIN_BIN, owner you"

  scratch_repo "$WORK/repo-shared-text"
  SHARED_STATUS=0
  SHARED_TEXT=$(cd "$WORK/repo-shared-text" && PATH="$MAIN_BIN:$PATH" "$MAIN_BIN/conductor" init --hook 2>&1) || SHARED_STATUS=$?
  echo "---- conductor init --hook output ----"
  printf '%s\n' "$SHARED_TEXT"
  echo "---- end (exit code $SHARED_STATUS) ----"
  [ "$SHARED_STATUS" -eq 0 ] || fail "shared group: init --hook exited $SHARED_STATUS"
  printf '%s' "$SHARED_TEXT" | grep -qF "${MAIN_BIN}, was not recorded" ||
    fail "shared group: init does not say the directory was not recorded"
  printf '%s' "$SHARED_TEXT" | grep -qF "chmod go-w $MAIN_BIN" ||
    fail "shared group: init does not give the chmod go-w advice"
  pass "shared group: init says $MAIN_BIN was not recorded and why"
else
  section "Case 3 skipped (set E2E_247_SHARED_GROUP=1 to run it)"
fi

section "All assertions passed"
