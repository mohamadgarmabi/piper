import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NpmAdapter } from '@piper-dev/adapter-npm';
import { PnpmAdapter } from '@piper-dev/adapter-pnpm';
import type { PackageManagerAdapter, PiperConfig } from '@piper-dev/core';
import { loadConfig, Piper } from '@piper-dev/core';
import { NxWorkspaceProvider } from './nx-workspace-provider.js';

export async function selectAdapter(root: string, config: PiperConfig): Promise<PackageManagerAdapter> {
  if (config.packageManager === 'pnpm') return new PnpmAdapter();
  if (config.packageManager === 'npm') return new NpmAdapter();
  const pnpm = new PnpmAdapter();
  return (await pnpm.detect(root)) ? pnpm : new NpmAdapter();
}

/** Build a Piper engine wired to the Nx Project Graph. */
export async function createPiper(workspaceRoot: string): Promise<Piper> {
  const config = await loadConfig(workspaceRoot);
  return new Piper({
    workspaceRoot,
    config,
    provider: await NxWorkspaceProvider.fromWorkspace(workspaceRoot, config),
    adapter: await selectAdapter(workspaceRoot, config),
  });
}

/**
 * Package names affected between two git refs, according to `nx show projects --affected`.
 * Used to find which Piper packages have changes worth releasing.
 */
export async function affectedPackages(piper: Piper, base: string, head = 'HEAD'): Promise<string[]> {
  const { stdout } = await promisify(execFile)('npx', ['nx', 'show', 'projects', '--affected', `--base=${base}`, `--head=${head}`, '--json'], {
    cwd: piper.root,
    maxBuffer: 16 * 1024 * 1024,
  });
  const nxNames = new Set(JSON.parse(stdout) as string[]);
  const graph = await piper.graph();
  // Nx project names can differ from package names; match on either.
  const devkit = await import('@nx/devkit');
  const nxGraph = await devkit.createProjectGraphAsync({ exitOnError: false });
  const affectedRoots = new Set(
    Object.values(nxGraph.nodes)
      .filter((n) => nxNames.has(n.name))
      .map((n) => n.data.root.replace(/\\/g, '/')),
  );
  return graph.packages.filter((p) => affectedRoots.has(p.root)).map((p) => p.name);
}
