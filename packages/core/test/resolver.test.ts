import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolve, ResolutionError, type ArtifactMetadata, type ArtifactSource } from '../src/index.js';

/** In-memory artifact source: { name: { version: internalDeps } } */
function source(db: Record<string, Record<string, Record<string, string>>>): ArtifactSource {
  return {
    async versions(n) {
      return Object.keys(db[n] ?? {});
    },
    async get(n, v) {
      const deps = db[n]?.[v];
      if (!deps) return null;
      return { name: n, version: v, integrity: `sha512-${n}${v}`, sha256: '', tarball: `${n}-${v}.tgz`, dependencies: deps, externalDependencies: {}, createdAt: '', fileCount: 1 } satisfies ArtifactMetadata;
    },
  };
}

const db = {
  utils: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
  ui: { '2.3.1': { utils: '^1.0.0' }, '2.4.0': { utils: '^1.1.0' }, '3.0.0': { utils: '^2.0.0' } },
  auth: { '1.2.0': { utils: '1.0.0' } },
};

const asMap = (r: { name: string; version: string }[]) => Object.fromEntries(r.map((p) => [p.name, p.version]));

describe('resolve', () => {
  it('resolves transitive dependencies to the highest satisfying version', async () => {
    const r = await resolve(source(db), { consumer: 'app', requests: { ui: '2.4.0' } });
    assert.deepEqual(asMap(r), { ui: '2.4.0', utils: '1.1.0' });
    assert.equal(r.find((p) => p.name === 'utils')!.direct, false);
  });

  it('prefers locked versions that still satisfy constraints (minimal change)', async () => {
    const r = await resolve(source(db), { consumer: 'app', requests: { ui: '2.3.1' }, locked: { utils: '1.0.0' } });
    assert.deepEqual(asMap(r), { ui: '2.3.1', utils: '1.0.0' });
  });

  it('drops a locked version once it no longer satisfies', async () => {
    const r = await resolve(source(db), { consumer: 'app', requests: { ui: '2.4.0' }, locked: { utils: '1.0.0' } });
    assert.equal(asMap(r).utils, '1.1.0');
  });

  it('reports conflicts with every constraint', async () => {
    await assert.rejects(resolve(source(db), { consumer: 'app', requests: { ui: '3.0.0', auth: '1.2.0' } }), (e: Error) => {
      assert.ok(e instanceof ResolutionError);
      assert.match(e.message, /ui@3\.0\.0 requires utils@\^2\.0\.0/);
      assert.match(e.message, /auth@1\.2\.0 requires utils@1\.0\.0/);
      return true;
    });
  });

  it('is deterministic', async () => {
    const a = await resolve(source(db), { consumer: 'app', requests: { auth: '1.2.0', ui: '^2' } });
    const b = await resolve(source(db), { consumer: 'app', requests: { ui: '^2', auth: '1.2.0' } });
    assert.deepEqual(asMap(a), asMap(b));
    assert.deepEqual(asMap(a), { auth: '1.2.0', ui: '2.3.1', utils: '1.0.0' });
  });

  it('fails clearly for unreleased packages', async () => {
    await assert.rejects(resolve(source(db), { consumer: 'app', requests: { nope: '1.0.0' } }), /No released versions of "nope"/);
  });
});
