import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { ArtifactStore, createTarball, IntegrityError, readTarball } from '../src/index.js';
import { tmpWorkspace } from './fixture.js';

describe('tarball', () => {
  it('is byte-for-byte deterministic regardless of entry order', () => {
    const a = createTarball([
      { path: 'b.js', data: Buffer.from('b') },
      { path: 'a.js', data: Buffer.from('a') },
    ]);
    const b = createTarball([
      { path: 'a.js', data: Buffer.from('a') },
      { path: 'b.js', data: Buffer.from('b') },
    ]);
    assert.ok(a.equals(b));
  });

  it('round-trips long paths', () => {
    const long = `${'deep/'.repeat(30)}file.js`;
    const entries = readTarball(createTarball([{ path: long, data: Buffer.from('x') }]));
    assert.equal(entries[0]!.path, long);
    assert.equal(entries[0]!.data.toString(), 'x');
  });
});

describe('ArtifactStore', () => {
  const setup = async () => {
    const root = await tmpWorkspace({
      'packages/ui/package.json': { name: 'ui', version: '1.0.0', files: ['lib'], dependencies: { utils: 'workspace:^', react: '^18.0.0' } },
      'packages/ui/lib/index.js': 'export default 1;\n',
      'packages/ui/src/index.ts': 'not packed (files field)\n',
      'packages/ui/node_modules/x/index.js': 'never packed\n',
      'packages/ui/README.md': '# ui\n',
    });
    return { root, store: new ArtifactStore(root), sourceDir: path.join(root, 'packages/ui') };
  };

  it('packs reproducibly and honours "files"', async () => {
    const { store, sourceDir } = await setup();
    const input = { name: 'ui', version: '1.0.0', sourceDir, internalDependencies: { utils: '^1.0.0' } };
    const one = await store.pack(input);
    const two = await store.pack(input);
    assert.equal(one.metadata.integrity, two.metadata.integrity);
    const files = readTarball(one.tarball).map((e) => e.path).sort();
    assert.deepEqual(files, ['README.md', 'lib/index.js', 'package.json']);
    const manifest = JSON.parse(readTarball(one.tarball).find((e) => e.path === 'package.json')!.data.toString());
    assert.deepEqual(manifest.dependencies, { react: '^18.0.0' }, 'internal deps are removed from the package manager view');
    assert.deepEqual(manifest.piper.dependencies, { utils: '^1.0.0' });
    assert.deepEqual(one.metadata.externalDependencies, { react: '^18.0.0' });
  });

  it('is immutable: same bytes are idempotent, different bytes are refused', async () => {
    const { store, sourceDir } = await setup();
    const input = { name: 'ui', version: '1.0.0', sourceDir, internalDependencies: {} };
    const first = await store.put(await store.pack(input));
    const again = await store.put(await store.pack(input));
    assert.equal(again.integrity, first.integrity);
    await fs.writeFile(path.join(sourceDir, 'lib/index.js'), 'export default 2;\n');
    await assert.rejects(store.put(await store.pack(input)), IntegrityError);
    assert.deepEqual(await store.versions('ui'), ['1.0.0']);
  });

  it('detects tampering', async () => {
    const { root, store, sourceDir } = await setup();
    const meta = await store.put(await store.pack({ name: 'ui', version: '1.0.0', sourceDir, internalDependencies: {} }));
    await store.verify('ui', '1.0.0');
    await fs.appendFile(path.join(root, meta.tarball), 'garbage');
    await assert.rejects(store.verify('ui', '1.0.0'), IntegrityError);
  });

  it('ignores and recovers interrupted releases (no metadata.json)', async () => {
    const { root, store } = await setup();
    await fs.mkdir(path.join(root, '.piper/store/ui/9.9.9'), { recursive: true });
    await fs.writeFile(path.join(root, '.piper/store/ui/9.9.9/ui-9.9.9.tgz'), 'partial');
    assert.deepEqual(await store.versions('ui'), []);
    assert.deepEqual(await store.recoverIncomplete(), ['ui@9.9.9']);
  });

  it('supports scoped package names', async () => {
    const root = await tmpWorkspace({ 'p/package.json': { name: '@acme/ui', version: '1.0.0' } });
    const store = new ArtifactStore(root);
    const meta = await store.put(await store.pack({ name: '@acme/ui', version: '1.0.0', sourceDir: path.join(root, 'p'), internalDependencies: {} }));
    assert.equal(meta.tarball, '.piper/store/@acme/ui/1.0.0/acme-ui-1.0.0.tgz');
    assert.deepEqual(await store.packages(), ['@acme/ui']);
  });
});
