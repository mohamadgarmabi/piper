import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { exists, matchesAny, readJson, toPosix } from './fs-utils.js';
import type { PiperConfig, WorkspaceProject, WorkspaceProvider } from './types.js';

export interface PackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  files?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  [key: string]: unknown;
}

export const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

export function allDependencyNames(pkg: PackageJson): string[] {
  const names = new Set<string>();
  for (const f of DEP_FIELDS) for (const n of Object.keys(pkg[f] ?? {})) names.add(n);
  return [...names];
}

/** Expand single-level directory globs such as `packages/*` (also `a/b/*`, `**` up to 4 levels). */
async function expandDirs(root: string, patterns: string[]): Promise<string[]> {
  const found = new Set<string>();
  async function walk(rel: string, depth: number) {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (matchesAny(r, patterns)) found.add(r);
      await walk(r, depth + 1);
    }
  }
  await walk('', 0);
  return [...found].sort();
}

/**
 * Nx-independent workspace discovery: every directory matching the configured
 * globs that contains a package.json becomes a project. This is what keeps
 * @piper-dev/core usable without Nx.
 */
export class FileSystemWorkspaceProvider implements WorkspaceProvider {
  readonly name = 'filesystem';

  constructor(
    private readonly root: string,
    private readonly config: PiperConfig,
  ) {}

  async listProjects(): Promise<WorkspaceProject[]> {
    const { packages, consumers } = this.config;
    const pkgDirs = (await expandDirs(this.root, packages.include)).filter((d) => !matchesAny(d, packages.exclude));
    const appDirs = (await expandDirs(this.root, consumers.include)).filter((d) => !matchesAny(d, consumers.exclude));

    const raw: { dir: string; kind: WorkspaceProject['kind']; pkg: PackageJson }[] = [];
    for (const [dirs, kind] of [
      [pkgDirs, 'package'],
      [appDirs, 'consumer'],
    ] as const) {
      for (const dir of dirs) {
        const file = path.join(this.root, dir, 'package.json');
        if (!(await exists(file))) continue;
        const pkg = await readJson<PackageJson>(file);
        if (!pkg.name) throw new Error(`${toPosix(path.join(dir, 'package.json'))} has no "name" field`);
        raw.push({ dir, kind, pkg });
      }
    }
    const names = new Set(raw.map((r) => r.pkg.name!));
    return raw.map(({ dir, kind, pkg }) => ({
      name: pkg.name!,
      root: dir,
      kind,
      outputPath: this.config.projects[pkg.name!]?.outputPath,
      dependsOn: allDependencyNames(pkg)
        .filter((n) => names.has(n))
        .sort(),
    }));
  }
}
