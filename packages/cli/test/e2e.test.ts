/**
 * End-to-end: real `piper` binary + real `npm install` in a throwaway npm
 * workspace. Verifies that two applications end up with *different* versions
 * of the same package on disk, installed from immutable artifacts (not
 * workspace symlinks), and that the lockfile matches the snapshots.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/bin.js');
const hasNpm = spawnSync('npm', ['--version'], { encoding: 'utf8' }).status === 0;

function piper(root: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [BIN, ...args, `--cwd=${root}`], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function write(root: string, rel: string, content: string | object) {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await fs.writeFile(path.join(root, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
}

async function resolveFrom(root: string, app: string, pkg: string): Promise<{ dir: string; version: string; isLink: boolean }> {
  // Mimic Node's lookup from the application directory upwards.
  let dir = path.join(root, app);
  for (;;) {
    const candidate = path.join(dir, 'node_modules', pkg);
    const stat = await fs.lstat(candidate).catch(() => null);
    if (stat) {
      const manifest = JSON.parse(await fs.readFile(path.join(candidate, 'package.json'), 'utf8'));
      return { dir: candidate, version: manifest.version, isLink: stat.isSymbolicLink() };
    }
    if (dir === root) throw new Error(`${pkg} not resolvable from ${app}`);
    dir = path.dirname(dir);
  }
}

describe('e2e: piper CLI with real npm', { skip: !hasNpm && 'npm not available' }, () => {
  it('installs different immutable versions of one package into two apps', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-e2e-'));
    await write(root, 'package.json', { name: 'e2e-ws', private: true, workspaces: ['packages/*', 'apps/*'] });
    await write(root, 'packages/utils/package.json', { name: 'utils', version: '1.0.0', main: 'index.js' });
    await write(root, 'packages/utils/index.js', 'module.exports = { tag: "utils-1.0.0" };\n');
    await write(root, 'packages/ui/package.json', { name: 'ui', version: '2.3.1', main: 'index.js', dependencies: { utils: '^1.0.0' } });
    await write(root, 'packages/ui/index.js', 'module.exports = { version: "2.3.1", utils: require("utils").tag };\n');
    await write(root, 'apps/app-a/package.json', { name: 'app-a', private: true, dependencies: { ui: '*' } });
    await write(root, 'apps/app-b/package.json', { name: 'app-b', private: true, dependencies: { ui: '*' } });

    assert.equal(piper(root, 'init').code, 0);
    assert.equal(piper(root, 'release', 'utils').code, 0);
    assert.equal(piper(root, 'release', 'ui').code, 0);
    assert.equal(piper(root, 'snapshot').code, 0);

    await write(root, 'packages/ui/index.js', 'module.exports = { version: "2.4.0", utils: require("utils").tag };\n');
    assert.equal(piper(root, 'release', 'ui', '--bump=minor').code, 0);
    const install = piper(root, 'install', 'ui@2.4.0', '--project=app-a');
    assert.equal(install.code, 0, install.err);

    execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: root, stdio: 'pipe' });

    const a = await resolveFrom(root, 'apps/app-a', 'ui');
    const b = await resolveFrom(root, 'apps/app-b', 'ui');
    assert.equal(a.version, '2.4.0');
    assert.equal(b.version, '2.3.1');
    assert.equal(a.isLink, false, 'app-a must not resolve ui through a workspace symlink');
    assert.equal(b.isLink, false, 'app-b must not resolve ui through a workspace symlink');

    // The code each app actually runs comes from its pinned artifact.
    const run = (app: string) =>
      execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("ui")))'], { cwd: path.join(root, app), encoding: 'utf8' });
    assert.deepEqual(JSON.parse(run('apps/app-a')), { version: '2.4.0', utils: 'utils-1.0.0' });
    assert.deepEqual(JSON.parse(run('apps/app-b')), { version: '2.3.1', utils: 'utils-1.0.0' });

    // Lockfile integrity agrees with the snapshots and every artifact verifies.
    const status = piper(root, 'status', '--json');
    assert.equal(status.code, 0, status.out);
    for (const c of JSON.parse(status.out).consumers) {
      assert.deepEqual(c.issues, [], `${c.consumer}: ${c.issues.join('; ')}`);
    }

    // Rollback app-a and reinstall: back on 2.3.1.
    assert.equal(piper(root, 'rollback', '--project=app-a').code, 0);
    execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: root, stdio: 'pipe' });
    assert.equal((await resolveFrom(root, 'apps/app-a', 'ui')).version, '2.3.1');
  });
});
