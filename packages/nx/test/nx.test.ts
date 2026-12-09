import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import type { ProjectGraph } from '@nx/devkit';
import { Piper, resolveConfig } from '@piper-dev/core';
import { NxWorkspaceProvider } from '../src/nx-workspace-provider.js';
import { createNodesV2 } from '../src/plugin.js';

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-nx-'));
  const files: Record<string, object> = {
    'piper.json': { packages: { include: ['libs/*'] }, consumers: { include: ['apps/*'] }, packageManager: 'npm' },
    'libs/shared-ui/package.json': { name: '@acme/ui', version: '1.0.0', dependencies: { '@acme/utils': 'workspace:^' } },
    'libs/shared-utils/package.json': { name: '@acme/utils', version: '1.0.0' },
    'libs/no-manifest/project.json': { name: 'no-manifest' },
    'apps/web/package.json': { name: 'web', private: true, dependencies: { '@acme/ui': 'workspace:*' } },
    'apps/web-e2e/package.json': { name: 'web-e2e', private: true },
  };
  for (const [rel, v] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), JSON.stringify(v));
  }
  return root;
}

// Nx project names intentionally differ from package names.
const graph: ProjectGraph = {
  nodes: {
    'shared-ui': { name: 'shared-ui', type: 'lib', data: { root: 'libs/shared-ui' } },
    'shared-utils': { name: 'shared-utils', type: 'lib', data: { root: 'libs/shared-utils' } },
    'no-manifest': { name: 'no-manifest', type: 'lib', data: { root: 'libs/no-manifest' } },
    web: { name: 'web', type: 'app', data: { root: 'apps/web' } },
    'web-e2e': { name: 'web-e2e', type: 'e2e', data: { root: 'apps/web-e2e' } },
  },
  dependencies: {
    'shared-ui': [{ source: 'shared-ui', target: 'shared-utils', type: 'static' }],
    web: [
      { source: 'web', target: 'shared-ui', type: 'static' },
      { source: 'web', target: 'npm:react', type: 'static' },
    ],
    'web-e2e': [{ source: 'web-e2e', target: 'web', type: 'implicit' }],
  },
};

describe('NxWorkspaceProvider', () => {
  it('maps the Nx project graph to Piper projects using package names', async () => {
    const root = await workspace();
    const provider = new NxWorkspaceProvider(root, resolveConfig({ packages: { include: ['libs/*'], exclude: [] } }), async () => graph);
    const projects = await provider.listProjects();
    assert.deepEqual(
      projects.map((p) => [p.name, p.kind, p.root, p.dependsOn]).sort(),
      [
        ['@acme/ui', 'package', 'libs/shared-ui', ['@acme/utils']],
        ['@acme/utils', 'package', 'libs/shared-utils', []],
        ['web', 'consumer', 'apps/web', ['@acme/ui']],
      ],
    );
  });

  it('drives the core engine end to end', async () => {
    const root = await workspace();
    const config = resolveConfig({ packages: { include: ['libs/*'], exclude: [] }, packageManager: 'npm' });
    const piper = new Piper({ workspaceRoot: root, config, provider: new NxWorkspaceProvider(root, config, async () => graph) });
    await piper.release('@acme/utils');
    await piper.release('@acme/ui');
    await piper.snapshot('web');
    const snap = await piper.snapshots.current('web');
    assert.deepEqual(Object.keys(snap!.packages), ['@acme/ui', '@acme/utils']);
  });
});

describe('createNodesV2', () => {
  it('infers release targets for packages and snapshot targets for apps', async () => {
    const root = await workspace();
    const [, fn] = createNodesV2;
    const files = ['libs/shared-ui/package.json', 'apps/web/package.json', 'package.json', 'tools/x/package.json'];
    const results = await fn(files, undefined, { workspaceRoot: root, nxJsonConfiguration: {} });
    const byFile = Object.fromEntries(results.map(([f, r]) => [f, r.projects]));
    assert.deepEqual(Object.keys(byFile).sort(), ['apps/web/package.json', 'libs/shared-ui/package.json']);
    const ui = byFile['libs/shared-ui/package.json']!['libs/shared-ui']!;
    assert.equal(ui.targets!['piper-release']!.executor, '@piper-dev/nx:release');
    assert.deepEqual(ui.targets!['piper-release']!.dependsOn, ['build']);
    assert.equal(byFile['apps/web/package.json']!['apps/web']!.targets!['piper-snapshot']!.executor, '@piper-dev/nx:snapshot');
  });

  it('does nothing when piper.json is absent', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-nx-empty-'));
    const [, fn] = createNodesV2;
    assert.deepEqual(await fn(['libs/a/package.json'], undefined, { workspaceRoot: root, nxJsonConfiguration: {} }), []);
  });
});
