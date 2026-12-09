import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type Files = Record<string, string | object>;

export async function writeFiles(root: string, files: Files): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
  }
}

export async function tmpWorkspace(files: Files): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'piper-test-'));
  await writeFiles(root, files);
  return root;
}

export const readJsonFile = async <T = any>(root: string, rel: string): Promise<T> => JSON.parse(await fs.readFile(path.join(root, rel), 'utf8')) as T;

/**
 * The scenario from the spec: packages ui/auth/utils, apps app-a/b/c.
 * ui depends on utils through the workspace protocol.
 */
export function monorepo(): Files {
  return {
    'package.json': { name: 'acme', private: true, workspaces: ['packages/*', 'apps/*'] },
    'piper.json': {
      packages: { include: ['packages/*'], exclude: ['packages/internal-*'] },
      consumers: { include: ['apps/*'], dependencyMode: 'snapshot' },
      policies: { breakingChanges: 'require-approval', updateDependents: 'manual' },
      packageManager: 'npm',
    },
    'packages/utils/package.json': { name: 'utils', version: '1.0.0', main: 'index.js' },
    'packages/utils/index.js': 'export const id = (x) => x;\n',
    'packages/ui/package.json': { name: 'ui', version: '2.3.1', main: 'index.js', dependencies: { utils: 'workspace:^', react: '^18.0.0' }, devDependencies: { typescript: '^5.0.0' } },
    'packages/ui/index.js': 'export const Button = "v2.3.1";\n',
    'packages/auth/package.json': { name: 'auth', version: '1.2.0', main: 'index.js' },
    'packages/auth/index.js': 'export const login = () => true;\n',
    'packages/internal-tools/package.json': { name: 'internal-tools', version: '0.0.1' },
    'apps/app-a/package.json': { name: 'app-a', private: true, dependencies: { ui: 'workspace:*', auth: 'workspace:*' } },
    'apps/app-b/package.json': { name: 'app-b', private: true, dependencies: { ui: 'workspace:*' } },
    'apps/app-c/package.json': { name: 'app-c', private: true, dependencies: { ui: 'workspace:*' } },
  };
}
