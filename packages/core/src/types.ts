/**
 * Core domain model for Piper.
 *
 * Nothing in this file (or anywhere in @piper-dev/core) may import Nx, Turborepo
 * or a specific package manager. Integrations are expressed as interfaces
 * (`WorkspaceProvider`, `PackageManagerAdapter`) that adapters implement.
 */

export type BumpType = 'major' | 'minor' | 'patch' | 'premajor' | 'preminor' | 'prepatch' | 'prerelease';

export type DependencyMode = 'linked' | 'snapshot' | 'registry';

export type ProjectKind = 'package' | 'consumer';

/** A project discovered in the workspace (by Nx or by plain file globs). */
export interface WorkspaceProject {
  /** Package name as it appears in package.json (e.g. `ui` or `@acme/ui`). */
  name: string;
  /** Root directory, relative to the workspace root, POSIX separators. */
  root: string;
  kind: ProjectKind;
  /** Directory to pack for a release, relative to the workspace root. Defaults to `root`. */
  outputPath?: string;
  /** Names of other workspace projects this project depends on. */
  dependsOn: string[];
}

/** Source of workspace structure. Implemented by core (file globs) and by @piper-dev/nx (Project Graph). */
export interface WorkspaceProvider {
  readonly name: string;
  listProjects(): Promise<WorkspaceProject[]>;
}

/** Metadata stored next to every immutable artifact. */
export interface ArtifactMetadata {
  name: string;
  version: string;
  /** npm-compatible SRI integrity of the tarball (`sha512-<base64>`). */
  integrity: string;
  /** Hex sha256 of the tarball, used for content addressing. */
  sha256: string;
  /** Tarball path relative to the workspace root. */
  tarball: string;
  /** Internal (Piper-managed) dependencies with the ranges recorded at release time. */
  dependencies: Record<string, string>;
  /** External dependencies, left to the package manager. */
  externalDependencies: Record<string, string>;
  createdAt: string;
  /** Number of files packed — informational. */
  fileCount: number;
}

/** One resolved package inside a snapshot. */
export interface SnapshotEntry {
  version: string;
  integrity: string;
  tarball: string;
  /** true if the consumer asked for it, false if it was pulled in transitively. */
  direct: boolean;
  /** Range requested by the consumer (direct) or by the dependent package (transitive). */
  requested: string;
}

/** Immutable, reproducible record of what a consumer uses. */
export interface DependencySnapshot {
  schemaVersion: 1;
  consumer: string;
  /** Monotonic revision, incremented on every change. */
  revision: number;
  createdAt: string;
  /** Direct requests: package name -> exact version or semver range. */
  requests: Record<string, string>;
  /** Fully resolved closure, sorted by package name for stable diffs. */
  packages: Record<string, SnapshotEntry>;
  /** Hash of `packages`, makes snapshot identity cheap to compare. */
  digest: string;
}

export interface PiperConfig {
  $schema?: string;
  versioning: {
    strategy: 'independent';
    source: 'version-plans' | 'cli';
  };
  packages: { include: string[]; exclude: string[] };
  consumers: { include: string[]; exclude: string[]; dependencyMode: DependencyMode };
  release: {
    registry?: string;
    channels: string[];
    autoPublish: boolean;
  };
  policies: {
    breakingChanges: 'allow' | 'require-approval' | 'deny';
    updateDependents: 'manual';
  };
  /** Package manager adapter to use: `npm`, `pnpm` or `auto`. */
  packageManager: 'npm' | 'pnpm' | 'auto';
  /** Per-project overrides keyed by project name. */
  projects: Record<string, ProjectOverride>;
}

export interface ProjectOverride {
  dependencyMode?: DependencyMode;
  outputPath?: string;
  policies?: Partial<PiperConfig['policies']>;
}

/** Writes a snapshot into a consumer in the shape the package manager understands. */
export interface PackageManagerAdapter {
  readonly name: string;
  /** Returns true if this adapter manages the workspace at `root`. */
  detect(root: string): Promise<boolean>;
  /**
   * Rewrite the consumer manifest so it points at the snapshot's artifacts.
   * Must be idempotent and must only touch Piper-managed dependencies.
   */
  applySnapshot(input: ApplySnapshotInput): Promise<ManifestChange[]>;
  /** Report lockfile entries that disagree with the snapshot. */
  verifyLockfile(input: ApplySnapshotInput): Promise<string[]>;
  /** The command a user (or CI) should run after manifests change. */
  installCommand(): string[];
}

export interface ApplySnapshotInput {
  workspaceRoot: string;
  consumer: WorkspaceProject;
  snapshot: DependencySnapshot;
  dryRun: boolean;
}

export interface ManifestChange {
  file: string;
  dependency: string;
  from: string | undefined;
  to: string | undefined;
}

/** A planned, not-yet-applied operation. Every mutating command produces one. */
export interface ExecutionPlan<T = unknown> {
  command: string;
  dryRun: boolean;
  steps: PlanStep[];
  warnings: string[];
  result?: T;
}

export interface PlanStep {
  action: string;
  target: string;
  detail?: string;
}
