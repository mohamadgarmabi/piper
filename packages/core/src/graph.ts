import type { WorkspaceProject } from './types.js';

/** Workspace dependency graph (source-level, not version-level). */
export class DependencyGraph {
  private readonly byName = new Map<string, WorkspaceProject>();
  private readonly reverse = new Map<string, Set<string>>();

  constructor(projects: WorkspaceProject[]) {
    for (const p of projects) this.byName.set(p.name, p);
    for (const p of projects) {
      for (const d of p.dependsOn) {
        if (!this.byName.has(d)) continue;
        if (!this.reverse.has(d)) this.reverse.set(d, new Set());
        this.reverse.get(d)!.add(p.name);
      }
    }
  }

  get projects(): WorkspaceProject[] {
    return [...this.byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get packages(): WorkspaceProject[] {
    return this.projects.filter((p) => p.kind === 'package');
  }

  get consumers(): WorkspaceProject[] {
    return this.projects.filter((p) => p.kind === 'consumer');
  }

  get(name: string): WorkspaceProject | undefined {
    return this.byName.get(name);
  }

  require(name: string, kind?: WorkspaceProject['kind']): WorkspaceProject {
    const p = this.byName.get(name);
    if (!p || (kind && p.kind !== kind)) {
      const pool = kind ? this.projects.filter((x) => x.kind === kind) : this.projects;
      const label = kind === 'consumer' ? 'application' : kind ?? 'project';
      throw new Error(`Unknown ${label} "${name}". Known: ${pool.map((x) => x.name).join(', ') || '(none)'}`);
    }
    return p;
  }

  /** Direct dependents of `name`. */
  dependentsOf(name: string): string[] {
    return [...(this.reverse.get(name) ?? [])].sort();
  }

  /** Every project that depends on `name`, directly or transitively. */
  transitiveDependentsOf(name: string): string[] {
    const seen = new Set<string>();
    const stack = [name];
    while (stack.length) {
      for (const d of this.dependentsOf(stack.pop()!)) {
        if (!seen.has(d)) {
          seen.add(d);
          stack.push(d);
        }
      }
    }
    return [...seen].sort();
  }

  /** Internal dependencies of `name` that are Piper-managed packages. */
  internalDepsOf(name: string): string[] {
    return (this.byName.get(name)?.dependsOn ?? []).filter((d) => this.byName.get(d)?.kind === 'package').sort();
  }

  /** Dependencies-first order. Throws on cycles with the offending path. */
  topologicalOrder(): string[] {
    const order: string[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (n: string, trail: string[]) => {
      const s = state.get(n);
      if (s === 'done') return;
      if (s === 'visiting') throw new Error(`Dependency cycle detected: ${[...trail, n].join(' -> ')}`);
      state.set(n, 'visiting');
      for (const d of this.internalDepsOf(n)) visit(d, [...trail, n]);
      state.set(n, 'done');
      order.push(n);
    };
    for (const p of this.projects) visit(p.name, []);
    return order;
  }
}
