// A copy of the node running the tests, in a directory the test user owns.
//
// The pre-commit hook re-checks every directory on the way to the node
// `conductor init --hook` recorded, at every commit (issue 242), and does not
// use one under a directory writable by everyone without the sticky bit. A
// hosted GitHub runner keeps node in its tool cache, /opt/hostedtoolcache,
// whose directories (and /opt itself) are mode 0777 without the sticky bit,
// so a hook recording that node refuses it there, correctly. A test that
// means to run the real recorded pair through a commit records this copy
// instead: a 0755 directory the test user owns, directly under the
// realpath of the temp directory (/tmp on the runner, 1777 and owned by
// root; a per-user directory on macOS).
import { chmodSync, copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let copied: string | null = null;

/** The absolute path of the copy, made on first use and reused after. */
export function privateNode(): string {
  if (copied === null) {
    const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'conductor-node-'));
    chmodSync(dir, 0o755);
    const node = path.join(dir, 'node');
    copyFileSync(realpathSync(process.execPath), node);
    chmodSync(node, 0o755);
    copied = node;
  }
  return copied;
}

/** Removes the copy, if one was made. For an afterAll. */
export function removePrivateNode(): void {
  if (copied !== null) {
    rmSync(path.dirname(copied), { recursive: true, force: true });
    copied = null;
  }
}
