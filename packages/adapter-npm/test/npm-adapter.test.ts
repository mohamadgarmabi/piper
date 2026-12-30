import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import type { DependencySnapshot, WorkspaceProject } from '@piper-dev/core';
import { NpmAdapter } from '../src/index.js';

async function workspace(appPkg: object, lock?: object) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-npm-'));
  await fs.mkdir(path.join(root, 'apps/app-a'), { recursive: true });
  await fs.writeFile(path.join(root, 'piper.json'), JSON.stringify({ packageManager: 'npm' }));
  await fs.writeFile(path.join(root, 'apps/app-a/package.json'), JSON.stringify(appPkg, null, 4) + '\n');
  if (lock) await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify(lock));
  return root;
}

const consumer: WorkspaceProject = { name: 'app-a', root: 'apps/app-a', kind: 'consumer', dependsOn: ['ui'] };
const snapshot: DependencySnapshot = {
  schemaVersion: 1,
  consumer: 'app-a',
  revision: 1,
  createdAt: '',
  requests: { ui: '2.4.0' },
  digest: '',
  packages: {
    ui: { version: '2.4.0', integrity: 'sha512-UI', tarball: '.piper/store/ui/2.4.0/ui-2.4.0.tgz', direct: true, requested: '2.4.0' },
    utils: { version: '1.0.0', integrity: 'sha512-UT', tarball: '.piper/store/utils/1.0.0/utils-1.0.0.tgz', direct: false, requested: '^1.0.0' },
  },
};

describe('NpmAdapter', () => {
  it('rewrites only Piper-managed deps, keeps formatting, and is idempotent', async () => {
    const root = await workspace({
      name: 'app-a',
      dependencies: { ui: 'workspace:*', react: '^18.0.0', old: 'file:../../.piper/store/old/1.0.0/old-1.0.0.tgz' },
      devDependencies: { vitest: '^1.0.0' },
    });
    const adapter = new NpmAdapter();
    const input = { workspaceRoot: root, consumer, snapshot, dryRun: false };

    const dry = await adapter.applySnapshot({ ...input, dryRun: true });
    assert.equal(dry.length, 3);
    assert.match(await fs.readFile(path.join(root, 'apps/app-a/package.json'), 'utf8'), /workspace:\*/, 'dry-run does not write');

    const changes = await adapter.applySnapshot(input);
    assert.deepEqual(
      changes.map((c) => [c.dependency, c.to]),
      [
        ['ui', 'file:../../.piper/store/ui/2.4.0/ui-2.4.0.tgz'],
        ['utils', 'file:../../.piper/store/utils/1.0.0/utils-1.0.0.tgz'],
        ['old', undefined],
      ],
    );
    const text = await fs.readFile(path.join(root, 'apps/app-a/package.json'), 'utf8');
    assert.match(text, /^ {4}"name"/m, '4-space indent preserved');
    const pkg = JSON.parse(text);
    assert.equal(pkg.dependencies.react, '^18.0.0');
    assert.equal(pkg.devDependencies.vitest, '^1.0.0');
    assert.deepEqual(await adapter.applySnapshot(input), [], 'second run is a no-op');
  });

  it('verifies package-lock.json against the snapshot', async () => {
    const root = await workspace(
      { name: 'app-a' },
      {
        packages: {
          'apps/app-a/node_modules/ui': { resolved: 'file:.piper/store/ui/2.4.0/ui-2.4.0.tgz', integrity: 'sha512-UI' },
          'node_modules/utils': { resolved: 'file:.piper/store/utils/1.0.0/utils-1.0.0.tgz', integrity: 'sha512-OTHER' },
        },
      },
    );
    const problems = await new NpmAdapter().verifyLockfile({ workspaceRoot: root, consumer, snapshot, dryRun: true });
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /integrity for utils@1\.0\.0 does not match/);
  });
});
