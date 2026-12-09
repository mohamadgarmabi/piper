import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ProjectGraph } from '@nx/devkit';
import type { PiperConfig, WorkspaceProject, WorkspaceProvider } from '@piper-dev/core';
import { matchesAny } from '@piper-dev/core';

/**
 * WorkspaceProvider backed by the Nx Project Graph. Nx stays the source of
 * truth for which projects exist and how they depend on each other; Piper
 * only adds version information on top.
 *
 * Classification:
 *  - consumer: Nx type `app`, or root matches `consumers.include`
 *  - package:  Nx type `lib` whose root matches `packages.include`
 *  - e2e projects, excluded globs and projects without package.json are ignored
 */
export class NxWorkspaceProvider implements WorkspaceProvider {
  readonly name = 'nx';

  constructor(
    private readonly workspaceRoot: string,
    private readonly config: PiperConfig,
    private readonly loadGraph: () => Promise<ProjectGraph>,
  ) {}

  /** Provider that computes the graph with the workspace's installed Nx. */
  static async fromWorkspace(workspaceRoot: string, config: PiperConfig): Promise<NxWorkspaceProvider> {
    const devkit = await import('@nx/devkit');
    return new NxWorkspaceProvider(workspaceRoot, config, () => devkit.createProjectGraphAsync({ exitOnError: false }));
  }

  async listProjects(): Promise<WorkspaceProject[]> {
    const graph = await this.loadGraph();
    const nxToPkg = new Map<string, string>();
    const projects: (WorkspaceProject & { nxName: string })[] = [];

    for (const node of Object.values(graph.nodes)) {
      if (node.type === 'e2e') continue;
      const root = node.data.root.replace(/\\/g, '/');
      const kind = this.classify(node.type, root);
      if (!kind) continue;
      const pkgName = await this.packageName(root);
      if (!pkgName) continue;
      nxToPkg.set(node.name, pkgName);
      projects.push({
        nxName: node.name,
        name: pkgName,
        root,
        kind,
        outputPath: this.config.projects[pkgName]?.outputPath ?? this.config.projects[node.name]?.outputPath,
        dependsOn: [],
      });
    }
    for (const p of projects) {
      const deps = (graph.dependencies[p.nxName] ?? [])
        .map((d) => nxToPkg.get(d.target))
        .filter((d): d is string => !!d && d !== p.name);
      p.dependsOn = [...new Set(deps)].sort();
    }
    return projects.map(({ nxName: _nx, ...rest }) => rest);
  }

  private classify(type: string, root: string): WorkspaceProject['kind'] | null {
    const { packages, consumers } = this.config;
    if (matchesAny(root, consumers.exclude) || matchesAny(root, packages.exclude)) return null;
    if (matchesAny(root, consumers.include)) return 'consumer';
    if (matchesAny(root, packages.include)) return 'package';
    if (type === 'app') return 'consumer';
    return null;
  }

  private async packageName(root: string): Promise<string | null> {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(this.workspaceRoot, root, 'package.json'), 'utf8')) as { name?: string };
      return pkg.name ?? null;
    } catch {
      return null;
    }
  }
}
