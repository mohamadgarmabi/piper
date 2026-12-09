import * as path from 'node:path';
import { ArtifactStore, PIPER_DIR } from './artifact-store.js';
import { ChannelManager } from './channels.js';
import { dependencyModeFor, loadConfig } from './config.js';
import { resolve } from './dependency-resolver.js';
import { PiperError, PolicyError, ResolutionError } from './errors.js';
import { exists, readJson, withLock } from './fs-utils.js';
import { DependencyGraph } from './graph.js';
import { checkIsolation, type IsolationIssue } from './isolation.js';
import { checkUpgrade, enforce, evaluateRelease } from './policy-engine.js';
import * as semver from './semver.js';
import { buildSnapshot, diffSnapshots, SnapshotManager, type SnapshotChange } from './snapshot-manager.js';
import type {
  ArtifactMetadata,
  BumpType,
  DependencyMode,
  DependencySnapshot,
  ExecutionPlan,
  ManifestChange,
  PackageManagerAdapter,
  PiperConfig,
  PlanStep,
  WorkspaceProject,
  WorkspaceProvider,
} from './types.js';
import { allDependencyNames, FileSystemWorkspaceProvider, type PackageJson } from './workspace.js';

export interface PiperOptions {
  workspaceRoot: string;
  config: PiperConfig;
  provider?: WorkspaceProvider;
  adapter?: PackageManagerAdapter;
  now?: () => Date;
}

export interface ReleaseOptions {
  bump?: BumpType;
  version?: string;
  preid?: string;
  approve?: boolean;
  dryRun?: boolean;
}

export interface ReleaseResult {
  artifact: ArtifactMetadata;
  previous: string | null;
  /** Consumers currently using some version of the package. They are NOT updated. */
  consumers: { consumer: string; version: string }[];
  /** Workspace projects that depend on the package's source. */
  dependents: string[];
}

export interface SnapshotResult {
  consumer: string;
  snapshot: DependencySnapshot;
  changes: SnapshotChange[];
  manifestChanges: ManifestChange[];
  unchanged: boolean;
}

export interface ConsumerStatus {
  consumer: string;
  mode: DependencyMode;
  revision: number | null;
  packages: { name: string; version: string; direct: boolean; latest: string | null; outdated: boolean; integrityOk: boolean }[];
  issues: string[];
}

export interface StatusResult {
  consumers: ConsumerStatus[];
  packages: { name: string; versions: string[]; latest: string | null; usedBy: Record<string, string> }[];
}

/** Split `name@range`, supporting scoped names (`@scope/name@1.2.3`). */
export function parseSpec(spec: string): { name: string; range?: string } {
  const at = spec.lastIndexOf('@');
  if (at > 0) return { name: spec.slice(0, at), range: spec.slice(at + 1) || undefined };
  return { name: spec };
}

/**
 * Facade over the core modules. Every mutating method returns an
 * ExecutionPlan; with `dryRun` nothing is written.
 */
export class Piper {
  readonly store: ArtifactStore;
  readonly snapshots: SnapshotManager;
  readonly channels: ChannelManager;
  readonly provider: WorkspaceProvider;
  private graphPromise?: Promise<DependencyGraph>;
  private readonly now: () => Date;

  constructor(private readonly opts: PiperOptions) {
    this.store = new ArtifactStore(opts.workspaceRoot);
    this.snapshots = new SnapshotManager(opts.workspaceRoot);
    this.channels = new ChannelManager(opts.workspaceRoot, opts.config.release.channels);
    this.provider = opts.provider ?? new FileSystemWorkspaceProvider(opts.workspaceRoot, opts.config);
    this.now = opts.now ?? (() => new Date());
  }

  static async load(workspaceRoot: string, extra: Omit<PiperOptions, 'workspaceRoot' | 'config'> = {}): Promise<Piper> {
    return new Piper({ workspaceRoot, config: await loadConfig(workspaceRoot), ...extra });
  }

  get config(): PiperConfig {
    return this.opts.config;
  }

  get root(): string {
    return this.opts.workspaceRoot;
  }

  graph(): Promise<DependencyGraph> {
    this.graphPromise ??= this.provider.listProjects().then((p) => new DependencyGraph(p));
    return this.graphPromise;
  }

  private lock<T>(fn: () => Promise<T>) {
    return withLock(path.join(this.root, PIPER_DIR, 'lock'), fn);
  }

  // ------------------------------------------------------------- release

  async release(name: string, o: ReleaseOptions = {}): Promise<ExecutionPlan<ReleaseResult>> {
    const graph = await this.graph();
    const project = graph.require(name, 'package');
    const sourceDir = path.join(this.root, project.outputPath ?? project.root);
    const manifest = await readJson<PackageJson>(path.join(this.root, project.root, 'package.json'));
    const existing = await this.store.versions(name);
    const latest = existing.length ? existing[existing.length - 1]! : null;

    let version: string;
    if (o.version) {
      if (!semver.valid(o.version)) throw new PiperError(`"${o.version}" is not a valid semver version`);
      version = o.version;
    } else if (o.bump) {
      const base = latest ?? manifest.version ?? '0.0.0';
      version = semver.inc(base, o.bump, o.preid);
    } else if (!latest && manifest.version) {
      version = manifest.version; // first release: use the version in package.json
    } else {
      throw new PiperError(`Specify --bump or --version to release ${name}`, undefined, `Latest released version is ${latest}.`);
    }
    if (existing.includes(version)) {
      throw new PiperError(`${name}@${version} has already been released`, undefined, 'Artifacts are immutable; choose a new version.');
    }

    const warnings: string[] = [];
    const internalDependencies: Record<string, string> = {};
    for (const dep of graph.internalDepsOf(name)) {
      const spec = depSpec(manifest, dep);
      const depVersions = await this.store.versions(dep);
      const depLatest = (await this.store.latest(dep)) ?? depVersions[depVersions.length - 1];
      if (!depLatest) {
        throw new ResolutionError(`${name} depends on ${dep}, which has no released versions`, `Release it first: piper release ${dep}`);
      }
      const range = internalRange(spec, depLatest);
      if (!semver.maxSatisfying(depVersions, range)) {
        throw new ResolutionError(`${name} requires ${dep}@${range}, but no released version satisfies it (available: ${depVersions.join(', ')})`);
      }
      internalDependencies[dep] = range;
    }

    const lower = existing.filter((v) => semver.lt(v, version));
    const previous = lower.length ? lower[lower.length - 1]! : null;
    const decision = evaluateRelease(this.config, name, previous, version);
    if (decision.requiresApproval && o.approve) warnings.push(`${decision.reason}; approved via --approve`);
    if (!o.dryRun) enforce(decision, !!o.approve);
    else if (decision.reason && !o.approve) warnings.push(`${decision.reason}${decision.allowed ? ' and will require --approve' : ' and is denied by policy'}`);

    const packed = await this.store.pack({ name, version, sourceDir, internalDependencies });
    const consumers: ReleaseResult['consumers'] = [];
    for (const c of graph.consumers) {
      const snap = await this.snapshots.current(c.name);
      const entry = snap?.packages[name];
      if (entry) consumers.push({ consumer: c.name, version: entry.version });
    }
    if (consumers.length) {
      warnings.push(`Consumers are not upgraded automatically: ${consumers.map((c) => `${c.consumer} (${name}@${c.version})`).join(', ')}`);
    }

    const firstChannel = this.config.release.channels[0];
    const steps: PlanStep[] = [
      { action: 'pack', target: `${name}@${version}`, detail: `${packed.metadata.fileCount} files from ${path.relative(this.root, sourceDir) || '.'}` },
      { action: 'store', target: packed.metadata.tarball, detail: packed.metadata.integrity },
    ];
    if (firstChannel) steps.push({ action: 'channel', target: firstChannel, detail: `${name}@${version}` });
    if (this.config.release.autoPublish) warnings.push('release.autoPublish is set, but registry publishing is not implemented yet; the artifact is stored locally only.');

    let artifact: ArtifactMetadata = { ...packed.metadata, createdAt: this.now().toISOString() };
    if (!o.dryRun) {
      artifact = await this.lock(async () => {
        const recovered = await this.store.recoverIncomplete();
        if (recovered.length) warnings.push(`Cleaned up interrupted releases: ${recovered.join(', ')}`);
        const stored = await this.store.put(packed, this.now());
        if (firstChannel) {
          await this.channels.set(firstChannel, name, { version, integrity: stored.integrity, promotedAt: this.now().toISOString() });
        }
        return stored;
      });
    }
    return {
      command: 'release',
      dryRun: !!o.dryRun,
      steps,
      warnings,
      result: { artifact, previous, consumers, dependents: graph.transitiveDependentsOf(name) },
    };
  }

  // ------------------------------------------------------ install/upgrade

  async install(consumerName: string, spec: string, o: { dryRun?: boolean } = {}): Promise<ExecutionPlan<SnapshotResult>> {
    const { consumer, current } = await this.consumerContext(consumerName);
    const { name, range } = parseSpec(spec);
    (await this.graph()).require(name, 'package');
    const versions = await this.store.versions(name);
    const version = range ? semver.maxSatisfying(versions, range) : await this.store.latest(name);
    if (!version) {
      throw new ResolutionError(
        `No released version of ${name} matches "${range ?? 'latest'}" (available: ${versions.join(', ') || 'none'})`,
        `Release one with: piper release ${name}`,
      );
    }
    const requests = { ...current?.requests, [name]: version };
    return this.commit('install', consumer, current, requests, !!o.dryRun);
  }

  async upgrade(
    consumerName: string,
    name: string,
    o: { to?: string; allowBreaking?: boolean; dryRun?: boolean } = {},
  ): Promise<ExecutionPlan<SnapshotResult>> {
    const { consumer, current } = await this.consumerContext(consumerName);
    const currentVersion = current?.packages[name]?.version;
    if (!current || !(name in current.requests) || !currentVersion) {
      throw new PiperError(`${consumerName} does not directly depend on ${name}`, undefined, `Use: piper install ${name} --project=${consumerName}`);
    }
    const versions = await this.store.versions(name);
    const target = o.to ? semver.maxSatisfying(versions, o.to) : await this.store.latest(name);
    if (!target) throw new ResolutionError(`No released version of ${name} matches "${o.to ?? 'latest'}"`);
    const report = checkUpgrade(currentVersion, target);
    const policy = this.config.projects[consumerName]?.policies?.breakingChanges ?? this.config.policies.breakingChanges;
    if (report.breaking && !o.allowBreaking && policy !== 'allow') {
      throw new PolicyError(
        `Upgrading ${name} ${currentVersion} -> ${target} in ${consumerName} is a breaking (${report.change}) change`,
        'Review the changelog, then re-run with --allow-breaking.',
      );
    }
    const plan = await this.commit('upgrade', consumer, current, { ...current.requests, [name]: target }, !!o.dryRun);
    if (report.downgrade) plan.warnings.push(`${name} ${currentVersion} -> ${target} is a downgrade`);
    if (report.change === 'none') plan.warnings.push(`${name} is already at ${target}`);
    return plan;
  }

  // ---------------------------------------------------------- snapshots

  /** Create (from package.json) or refresh the snapshot of one consumer, or all if omitted. */
  async snapshot(consumerName?: string, o: { dryRun?: boolean } = {}): Promise<ExecutionPlan<SnapshotResult[]>> {
    const graph = await this.graph();
    const targets = consumerName
      ? [graph.require(consumerName, 'consumer')]
      : graph.consumers.filter((c) => dependencyModeFor(this.config, c.name) !== 'linked');
    const results: SnapshotResult[] = [];
    const steps: PlanStep[] = [];
    const warnings: string[] = [];
    for (const c of targets) {
      const { consumer, current } = await this.consumerContext(c.name);
      const requests = current?.requests ?? (await this.initialRequests(consumer, graph));
      if (!Object.keys(requests).length) {
        warnings.push(`${c.name} does not depend on any Piper-managed package; skipped`);
        continue;
      }
      const plan = await this.commit('snapshot', consumer, current, requests, !!o.dryRun);
      steps.push(...plan.steps);
      warnings.push(...plan.warnings);
      results.push(plan.result!);
    }
    return { command: 'snapshot', dryRun: !!o.dryRun, steps, warnings, result: results };
  }

  async rollback(consumerName: string, o: { to?: number; dryRun?: boolean } = {}): Promise<ExecutionPlan<SnapshotResult>> {
    const { consumer, current } = await this.consumerContext(consumerName);
    if (!current) throw new PiperError(`${consumerName} has no snapshot to roll back`);
    const targetRev = o.to ?? current.revision - 1;
    if (targetRev < 1) throw new PiperError(`${consumerName} is at its first snapshot revision; nothing to roll back to`);
    const target = await this.snapshots.revision(consumerName, targetRev);
    if (!this.snapshots.verifyDigest(target)) throw new PiperError(`Snapshot revision ${targetRev} of ${consumerName} has been modified (digest mismatch)`);
    for (const [n, e] of Object.entries(target.packages)) {
      const meta = await this.store.verify(n, e.version);
      if (meta.integrity !== e.integrity) throw new PiperError(`${n}@${e.version} in the store differs from revision ${targetRev}`);
    }
    const restored: DependencySnapshot = {
      ...target,
      revision: await this.snapshots.nextRevision(consumerName),
      createdAt: this.now().toISOString(),
    };
    const plan = await this.writeSnapshot('rollback', consumer, current, restored, !!o.dryRun);
    plan.steps.unshift({ action: 'restore', target: consumerName, detail: `revision ${targetRev} -> new revision ${restored.revision}` });
    return plan;
  }

  // ----------------------------------------------------------- read-only

  async status(): Promise<StatusResult> {
    const graph = await this.graph();
    const consumers: ConsumerStatus[] = [];
    const usage = new Map<string, Record<string, string>>();
    for (const c of graph.consumers) {
      const mode = dependencyModeFor(this.config, c.name);
      const snap = await this.snapshots.current(c.name);
      const issues: string[] = [];
      const packages: ConsumerStatus['packages'] = [];
      if (snap && !this.snapshots.verifyDigest(snap)) issues.push('Snapshot digest mismatch: the file was edited by hand');
      for (const [n, e] of Object.entries(snap?.packages ?? {})) {
        const latest = await this.store.latest(n);
        let integrityOk = true;
        try {
          const meta = await this.store.verify(n, e.version);
          integrityOk = meta.integrity === e.integrity;
        } catch {
          integrityOk = false;
        }
        if (!integrityOk) issues.push(`${n}@${e.version}: artifact missing or integrity mismatch`);
        packages.push({ name: n, version: e.version, direct: e.direct, latest, outdated: !!latest && semver.lt(e.version, latest), integrityOk });
        if (!usage.has(n)) usage.set(n, {});
        usage.get(n)![c.name] = e.version;
      }
      if (snap && mode === 'snapshot') {
        const isolated = Object.keys(snap.packages)
          .map((n) => graph.get(n))
          .filter((p): p is WorkspaceProject => !!p);
        const iso: IsolationIssue[] = await checkIsolation(this.root, c, isolated);
        issues.push(...iso.map((i) => i.message));
        if (this.opts.adapter) issues.push(...(await this.opts.adapter.verifyLockfile({ workspaceRoot: this.root, consumer: c, snapshot: snap, dryRun: true })));
      }
      consumers.push({ consumer: c.name, mode, revision: snap?.revision ?? null, packages, issues });
    }
    const packages: StatusResult['packages'] = [];
    for (const p of graph.packages) {
      const versions = await this.store.versions(p.name);
      packages.push({ name: p.name, versions, latest: await this.store.latest(p.name), usedBy: usage.get(p.name) ?? {} });
    }
    return { consumers, packages };
  }

  /**
   * Compare two snapshots. Forms:
   *  - diff(a, b)              current snapshot of consumer a vs consumer b
   *  - diff(a, undefined, f,t) revisions f and t of consumer a (t defaults to current)
   */
  async diff(a: string, b?: string, from?: number, to?: number): Promise<SnapshotChange[]> {
    const graph = await this.graph();
    graph.require(a, 'consumer');
    if (b) {
      graph.require(b, 'consumer');
      return diffSnapshots(await this.snapshots.current(a), await this.snapshots.current(b));
    }
    const current = await this.snapshots.current(a);
    const left = from !== undefined ? await this.snapshots.revision(a, from) : current && current.revision > 1 ? await this.snapshots.revision(a, current.revision - 1) : null;
    const right = to !== undefined ? await this.snapshots.revision(a, to) : current;
    return diffSnapshots(left, right);
  }

  async promote(spec: string, toChannel: string, o: { dryRun?: boolean } = {}): Promise<ExecutionPlan<{ channel: string; name: string; version: string }>> {
    const { name, range } = parseSpec(spec);
    if (!range || !semver.valid(range)) throw new PiperError('promote needs an exact version, e.g. ui@2.4.0');
    this.channels.assertKnown(toChannel);
    const meta = await this.store.verify(name, range);
    const prev = this.channels.previous(toChannel);
    if (prev) {
      const state = await this.channels.read(prev);
      if (state[name]?.version !== range) {
        throw new PolicyError(`${name}@${range} is not in channel "${prev}"`, `Promote it to "${prev}" first: piper promote ${name}@${range} --to=${prev}`);
      }
    }
    if (!o.dryRun) {
      await this.lock(() => this.channels.set(toChannel, name, { version: range, integrity: meta.integrity, promotedAt: this.now().toISOString() }));
    }
    return {
      command: 'promote',
      dryRun: !!o.dryRun,
      steps: [{ action: 'channel', target: toChannel, detail: `${name}@${range} (${meta.integrity})` }],
      warnings: [],
      result: { channel: toChannel, name, version: range },
    };
  }

  // ------------------------------------------------------------ helpers

  private async consumerContext(name: string) {
    const consumer = (await this.graph()).require(name, 'consumer');
    const mode = dependencyModeFor(this.config, name);
    if (mode === 'linked') {
      throw new PiperError(`${name} uses dependencyMode "linked"; Piper does not manage its dependencies`, undefined, `Set projects["${name}"].dependencyMode to "snapshot" in piper.json.`);
    }
    return { consumer, mode, current: await this.snapshots.current(name) };
  }

  /** Initial requests for a consumer without a snapshot: its internal deps, pinned to a released version. */
  private async initialRequests(consumer: WorkspaceProject, graph: DependencyGraph): Promise<Record<string, string>> {
    const manifest = await readJson<PackageJson>(path.join(this.root, consumer.root, 'package.json'));
    const requests: Record<string, string> = {};
    for (const dep of allDependencyNames(manifest).sort()) {
      if (graph.get(dep)?.kind !== 'package') continue;
      const spec = depSpec(manifest, dep);
      const versions = await this.store.versions(dep);
      const fromSpec = spec && semver.validRange(spec) ? semver.maxSatisfying(versions, spec) : null;
      const pick = fromSpec ?? (await this.store.latest(dep));
      if (!pick) throw new ResolutionError(`${consumer.name} depends on ${dep}, which has no released versions`, `Release it first: piper release ${dep}`);
      requests[dep] = pick;
    }
    return requests;
  }

  private async commit(
    command: string,
    consumer: WorkspaceProject,
    current: DependencySnapshot | null,
    requests: Record<string, string>,
    dryRun: boolean,
  ): Promise<ExecutionPlan<SnapshotResult>> {
    const locked = Object.fromEntries(Object.entries(current?.packages ?? {}).map(([n, e]) => [n, e.version]));
    const resolved = await resolve(this.store, { consumer: consumer.name, requests, locked });
    for (const r of resolved) await this.store.verify(r.name, r.version);
    const revision = current ? await this.snapshots.nextRevision(consumer.name) : 1;
    const next = buildSnapshot(consumer.name, requests, resolved, revision, this.now());
    return this.writeSnapshot(command, consumer, current, next, dryRun);
  }

  private async writeSnapshot(
    command: string,
    consumer: WorkspaceProject,
    current: DependencySnapshot | null,
    next: DependencySnapshot,
    dryRun: boolean,
  ): Promise<ExecutionPlan<SnapshotResult>> {
    const changes = diffSnapshots(current, next);
    const unchanged = !!current && current.digest === next.digest && sameRequests(current.requests, next.requests);
    const steps: PlanStep[] = changes.map((c) => ({
      action: c.kind,
      target: `${consumer.name}: ${c.name}`,
      detail: c.kind === 'changed' ? `${c.from} -> ${c.to}` : (c.to ?? c.from),
    }));
    const warnings: string[] = [];
    let manifestChanges: ManifestChange[] = [];
    const snapshot = unchanged ? current! : next;

    if (!unchanged) steps.push({ action: 'write', target: `.piper/snapshots (${consumer.name} revision ${next.revision})` });
    const adapter = this.opts.adapter;
    if (adapter) {
      manifestChanges = await adapter.applySnapshot({ workspaceRoot: this.root, consumer, snapshot, dryRun: true });
      for (const m of manifestChanges) steps.push({ action: 'manifest', target: m.file, detail: `${m.dependency}: ${m.from ?? '(none)'} -> ${m.to ?? '(removed)'}` });
    } else {
      warnings.push('No package manager adapter configured; consumer manifests were not updated.');
    }

    if (!dryRun && (!unchanged || manifestChanges.length)) {
      await this.lock(async () => {
        if (!unchanged) await this.snapshots.write(next);
        if (adapter) await adapter.applySnapshot({ workspaceRoot: this.root, consumer, snapshot, dryRun: false });
      });
    }
    if (manifestChanges.length && adapter) warnings.push(`Run \`${adapter.installCommand().join(' ')}\` to update node_modules and the lockfile.`);
    return { command, dryRun, steps, warnings, result: { consumer: consumer.name, snapshot, changes, manifestChanges, unchanged } };
  }
}

function sameRequests(a: Record<string, string>, b: Record<string, string>) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

function depSpec(pkg: PackageJson, dep: string): string | undefined {
  return pkg.dependencies?.[dep] ?? pkg.peerDependencies?.[dep] ?? pkg.optionalDependencies?.[dep] ?? pkg.devDependencies?.[dep];
}

/** Convert a workspace protocol spec into the range recorded in the artifact (pnpm semantics). */
export function internalRange(spec: string | undefined, latest: string): string {
  if (!spec) return `^${latest}`;
  const s = spec.startsWith('workspace:') ? spec.slice('workspace:'.length) : spec;
  if (s === '*' ) return latest;
  if (s === '^' || s === '') return `^${latest}`;
  if (s === '~') return `~${latest}`;
  if (s.startsWith('file:') || s.startsWith('link:')) return `^${latest}`;
  return semver.validRange(s) ? s : `^${latest}`;
}

export async function findWorkspaceRoot(start: string): Promise<string> {
  let dir = path.resolve(start);
  for (;;) {
    for (const marker of ['piper.json', 'nx.json', 'pnpm-workspace.yaml']) {
      if (await exists(path.join(dir, marker))) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}
