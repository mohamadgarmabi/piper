import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../src/main.js';

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-cli-'));
  const files: Record<string, object | string> = {
    'package.json': { name: 'ws', private: true, workspaces: ['packages/*', 'apps/*'] },
    'packages/ui/package.json': { name: 'ui', version: '2.3.1' },
    'packages/ui/index.js': 'export default 1;\n',
    'apps/app-a/package.json': { name: 'app-a', dependencies: { ui: 'workspace:*' } },
    'apps/app-b/package.json': { name: 'app-b', dependencies: { ui: 'workspace:*' } },
  };
  for (const [rel, v] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  }
  return root;
}

async function run(root: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main([...args, `--cwd=${root}`], { out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n')) };
}

describe('piper CLI', () => {
  it('runs the documented workflow with JSON output and exit codes', async () => {
    const root = await workspace();
    assert.equal((await run(root, 'init')).code, 0);
    assert.ok(await fs.stat(path.join(root, 'piper.json')));

    const dry = await run(root, 'release', 'ui', '--dry-run', '--json');
    assert.equal(dry.code, 0);
    assert.equal(dry.json().dryRun, true);
    await assert.rejects(fs.access(path.join(root, '.piper/store')));

    assert.equal((await run(root, 'release', 'ui')).code, 0);
    assert.equal((await run(root, 'snapshot')).code, 0);
    await fs.writeFile(path.join(root, 'packages/ui/index.js'), 'export default 2;\n');
    assert.equal((await run(root, 'release', 'ui', '--bump=minor')).code, 0);

    const install = await run(root, 'install', 'ui@2.4.0', '--project=app-a', '--json');
    assert.equal(install.code, 0, install.out);
    assert.equal(install.json().result.snapshot.packages.ui.version, '2.4.0');

    const graph = (await run(root, 'graph', '--json')).json();
    assert.deepEqual(graph.consumers.map((c: any) => [c.consumer, c.packages.ui]), [
      ['app-a', '2.4.0'],
      ['app-b', '2.3.1'],
    ]);

    const diff = await run(root, 'diff', 'app-a', 'app-b');
    assert.match(diff.out, /~ ui {2}2\.4\.0 -> 2\.3\.1/);

    // Breaking release without approval -> policy exit code 3.
    const major = await run(root, 'release', 'ui', '--bump=major', '--json');
    assert.equal(major.code, 3);
    assert.match(major.json().error.hint, /--approve/);

    assert.equal((await run(root, 'rollback', '--project=app-a')).code, 0);
    const status = (await run(root, 'status', '--json')).json();
    assert.equal(status.consumers.find((c: any) => c.consumer === 'app-a').packages[0].version, '2.3.1');
  });

  it('returns usage errors with exit code 2', async () => {
    const root = await workspace();
    assert.equal((await run(root, 'install', 'ui')).code, 2);
    assert.equal((await run(root, 'frobnicate')).code, 2);
    assert.equal((await run(root, 'release', 'ui', '--bump=huge')).code, 2);
    assert.equal((await run(root, '--unknown-flag')).code, 2);
  });

  it('returns resolution errors with exit code 5', async () => {
    const root = await workspace();
    await run(root, 'init');
    const r = await run(root, 'snapshot');
    assert.equal(r.code, 5);
    assert.match(r.err, /piper release ui/);
  });
});
