import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
  ArtifactStore,
  ConfigError,
  ExitCode,
  loadConfig,
  Piper,
  PolicyError,
  readTarball,
  type ApplySnapshotInput,
  type ManifestChange,
  type PackageManagerAdapter,
} from '../src/index.js';
import { monorepo, readJsonFile, tmpWorkspace, writeFiles } from './fixture.js';

/** Test adapter recording the file: specs it would write (mirrors @piper-dev/adapter-npm). */
class RecordingAdapter implements PackageManagerAdapter {
  readonly name = 'recording';
  async detect() {
    return true;
  }
  async applySnapshot(input: ApplySnapshotInput): Promise<ManifestChange[]> {
    const file = path.join(input.workspaceRoot, input.consumer.root, 'package.json');
    const pkg = JSON.parse(await fs.readFile(file, 'utf8'));
    const changes: ManifestChange[] = [];
    for (const [n, e] of Object.entries(input.snapshot.packages)) {
      const to = `file:${path.relative(path.dirname(file), path.join(input.workspaceRoot, e.tarball))}`;
      if (pkg.dependencies[n] !== to) changes.push({ file, dependency: n, from: pkg.dependencies[n], to });
      pkg.dependencies[n] = to;
    }
    for (const n of Object.keys(pkg.dependencies)) {
      if (!(n in input.snapshot.packages) && String(pkg.dependencies[n]).includes('.piper/store')) {
        changes.push({ file, dependency: n, from: pkg.dependencies[n], to: undefined });
        delete pkg.dependencies[n];
      }
    }
    if (!input.dryRun && changes.length) await fs.writeFile(file, JSON.stringify(pkg, null, 2) + '\n');
    return changes;
  }
  async verifyLockfile() {
    return [];
  }
  installCommand() {
    return ['npm', 'install'];
  }
}

async function setup() {
  const root = await tmpWorkspace(monorepo());
  let t = Date.parse('2026-01-01T00:00:00Z');
  const piper = () => loadConfig(root).then((config) => new Piper({ workspaceRoot: root, config, adapter: new RecordingAdapter(), now: () => new Date((t += 1000)) }));
  return { root, piper };
}

const versionsIn = async (p: Piper, app: string) =>
  Object.fromEntries(Object.entries((await p.snapshots.current(app))!.packages).map(([n, e]) => [n, e.version]));

describe('end-to-end: multiple applications on different versions of the same package (no Nx, no npm)', () => {
  it('runs the full release / install / upgrade / rollback lifecycle', async () => {
    const { root, piper } = await setup();
    let p = await piper();

    // Discovery without Nx, excluding packages/internal-*.
    const graph = await p.graph();
    assert.deepEqual(graph.packages.map((x) => x.name), ['auth', 'ui', 'utils']);
    assert.deepEqual(graph.consumers.map((x) => x.name), ['app-a', 'app-b', 'app-c']);
    assert.equal(p.provider.name, 'filesystem');

    // Releasing ui before utils fails with guidance.
    await assert.rejects(p.release('ui'), /depends on utils, which has no released versions/);

    await p.release('utils'); // 1.0.0 from package.json
    await p.release('auth'); // 1.2.0
    const r231 = await p.release('ui'); // 2.3.1
    assert.equal(r231.result!.artifact.version, '2.3.1');
    assert.deepEqual(r231.result!.artifact.dependencies, { utils: '^1.0.0' });

    // Initial snapshots for every app pin today's versions.
    const snap = await p.snapshot();
    assert.equal(snap.result!.length, 3);
    for (const app of ['app-a', 'app-b', 'app-c']) assert.equal((await versionsIn(p, app)).ui, '2.3.1');
    assert.deepEqual(await versionsIn(p, 'app-a'), { auth: '1.2.0', ui: '2.3.1', utils: '1.0.0' }, 'transitive utils is included');

    // Change ui source and release 2.4.0. Consumers are NOT upgraded.
    await writeFiles(root, { 'packages/ui/index.js': 'export const Button = "v2.4.0";\n' });
    const r240 = await p.release('ui', { bump: 'minor' });
    assert.equal(r240.result!.artifact.version, '2.4.0');
    assert.deepEqual(r240.result!.consumers.map((c) => c.consumer), ['app-a', 'app-b', 'app-c']);
    assert.match(r240.warnings.join('\n'), /not upgraded automatically/);
    for (const app of ['app-a', 'app-b', 'app-c']) assert.equal((await versionsIn(p, app)).ui, '2.3.1');

    // Breaking release requires approval by policy.
    await writeFiles(root, { 'packages/ui/index.js': 'export const Button2 = "v3";\n' });
    await assert.rejects(p.release('ui', { bump: 'major' }), (e: Error) => e instanceof PolicyError && e.code === ExitCode.PolicyViolation);
    assert.equal((await p.release('ui', { bump: 'major', approve: true })).result!.artifact.version, '3.0.0');

    // app-a explicitly takes 2.4.0 — app-b and app-c are untouched (snapshot + manifest).
    const appBBefore = await fs.readFile(path.join(root, 'apps/app-b/package.json'), 'utf8');
    const appBSnapBefore = await p.snapshots.current('app-b');
    await p.install('app-a', 'ui@2.4.0');
    assert.equal((await versionsIn(p, 'app-a')).ui, '2.4.0');
    assert.equal((await versionsIn(p, 'app-b')).ui, '2.3.1');
    assert.equal((await versionsIn(p, 'app-c')).ui, '2.3.1');
    assert.equal(await fs.readFile(path.join(root, 'apps/app-b/package.json'), 'utf8'), appBBefore);
    assert.deepEqual(await p.snapshots.current('app-b'), appBSnapBefore);
    const appA = await readJsonFile(root, 'apps/app-a/package.json');
    assert.equal(appA.dependencies.ui, 'file:../../.piper/store/ui/2.4.0/ui-2.4.0.tgz');
    assert.equal(appA.dependencies.utils, 'file:../../.piper/store/utils/1.0.0/utils-1.0.0.tgz', 'transitive deps are flattened');

    // The artifact app-a consumes contains exactly the 2.4.0 source.
    const store = new ArtifactStore(root);
    const tgz = await store.readTarball(await store.require('ui', '2.4.0'));
    assert.match(readTarball(tgz).find((e) => e.path === 'index.js')!.data.toString(), /v2\.4\.0/);

    // Breaking upgrade of app-b needs --allow-breaking.
    await assert.rejects(p.upgrade('app-b', 'ui'), /breaking \(major\) change/);
    await p.upgrade('app-b', 'ui', { allowBreaking: true });
    assert.equal((await versionsIn(p, 'app-b')).ui, '3.0.0');
    assert.equal((await versionsIn(p, 'app-c')).ui, '2.3.1');

    // Status shows the version matrix.
    const status = await p.status();
    assert.deepEqual(status.packages.find((x) => x.name === 'ui')!.usedBy, { 'app-a': '2.4.0', 'app-b': '3.0.0', 'app-c': '2.3.1' });
    assert.equal(status.consumers.find((c) => c.consumer === 'app-c')!.packages.find((x) => x.name === 'ui')!.outdated, true);

    // Diffs between apps and between revisions.
    assert.deepEqual(await p.diff('app-a', 'app-c'), [
      { name: 'auth', from: '1.2.0', kind: 'removed' },
      { name: 'ui', from: '2.4.0', to: '2.3.1', kind: 'changed' },
    ]);
    assert.deepEqual(await p.diff('app-a'), [{ name: 'ui', from: '2.3.1', to: '2.4.0', kind: 'changed' }]);

    // Rollback restores the previous snapshot (as a new revision) and the manifest.
    const rb = await p.rollback('app-a');
    assert.equal(rb.result!.snapshot.revision, 3);
    assert.equal((await versionsIn(p, 'app-a')).ui, '2.3.1');
    assert.equal((await readJsonFile(root, 'apps/app-a/package.json')).dependencies.ui, 'file:../../.piper/store/ui/2.3.1/ui-2.3.1.tgz');
    assert.deepEqual(await p.snapshots.revisions('app-a'), [1, 2, 3]);

    // Snapshots are reproducible: re-snapshotting changes nothing.
    const again = await p.snapshot('app-a');
    assert.equal(again.result![0]!.unchanged, true);

    // A fresh engine (e.g. another machine/CI) resolves the identical closure.
    p = await piper();
    const before = await p.snapshots.current('app-c');
    await p.snapshot('app-c');
    assert.equal((await p.snapshots.current('app-c'))!.digest, before!.digest);
  });

  it('dry-run writes nothing', async () => {
    const { root, piper } = await setup();
    const p = await piper();
    const plan = await p.release('utils', { dryRun: true });
    assert.equal(plan.dryRun, true);
    assert.ok(plan.steps.some((s) => s.action === 'store'));
    await assert.rejects(fs.access(path.join(root, '.piper')));
  });

  it('re-releasing the same version is refused (immutability)', async () => {
    const { piper } = await setup();
    const p = await piper();
    await p.release('utils');
    await assert.rejects(p.release('utils', { version: '1.0.0' }), /already been released/);
  });

  it('flags TypeScript path aliases that bypass isolation', async () => {
    const { root, piper } = await setup();
    await writeFiles(root, { 'tsconfig.base.json': '{\n  // nx style\n  "compilerOptions": { "paths": { "ui": ["packages/ui/index.js"], }, },\n}\n' });
    const p = await piper();
    await p.release('utils');
    await p.release('ui');
    await p.snapshot('app-b');
    const issues = (await p.status()).consumers.find((c) => c.consumer === 'app-b')!.issues;
    assert.ok(issues.some((i) => /path alias "ui"/.test(i)), issues.join('\n'));
  });

  it('linked consumers are left alone', async () => {
    const { root, piper } = await setup();
    const cfg = await readJsonFile(root, 'piper.json');
    cfg.projects = { 'app-c': { dependencyMode: 'linked' } };
    await writeFiles(root, { 'piper.json': cfg });
    const p = await piper();
    await p.release('utils');
    await p.release('ui');
    await p.release('auth');
    const res = await p.snapshot();
    assert.deepEqual(res.result!.map((r) => r.consumer), ['app-a', 'app-b']);
    await assert.rejects(p.install('app-c', 'ui'), /dependencyMode "linked"/);
  });

  it('promotes between channels preserving artifact identity', async () => {
    const { piper } = await setup();
    const p = await piper();
    const { artifact } = (await p.release('utils')).result!;
    await assert.rejects(p.promote('utils@1.0.0', 'production'), /not in channel "staging"/);
    await p.promote('utils@1.0.0', 'staging');
    await p.promote('utils@1.0.0', 'production');
    assert.equal((await p.channels.read('production')).utils!.integrity, artifact.integrity);
  });

  it('reports actionable config errors', async () => {
    const { root } = await setup();
    await writeFiles(root, { 'piper.json': { consumers: { dependencyMode: 'copy' }, colour: 'blue' } });
    await assert.rejects(loadConfig(root), (e: Error) => {
      assert.ok(e instanceof ConfigError);
      assert.match(e.message, /Unknown top-level key "colour"/);
      assert.match(e.message, /consumers\.dependencyMode must be one of "linked", "snapshot", "registry"/);
      return true;
    });
  });

  it('serialises concurrent releases safely', async () => {
    const { piper } = await setup();
    const [a, b] = await Promise.all([piper(), piper()]);
    await a.release('utils');
    const results = await Promise.allSettled([a.release('auth'), b.release('auth')]);
    // Either both succeed idempotently (same bytes) or the second is told it already exists.
    assert.ok(results.some((r) => r.status === 'fulfilled'));
    assert.deepEqual(await a.store.versions('auth'), ['1.2.0']);
    await a.store.verify('auth', '1.2.0');
  });
});
