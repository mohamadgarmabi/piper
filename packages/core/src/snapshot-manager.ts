import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { PIPER_DIR } from './artifact-store.js';
import type { ResolvedPackage } from './dependency-resolver.js';
import { PiperError } from './errors.js';
import { exists, readJson, sha256, stableStringify, writeJsonAtomic } from './fs-utils.js';
import type { DependencySnapshot, SnapshotEntry } from './types.js';

export const SNAPSHOT_DIR = `${PIPER_DIR}/snapshots`;

const fileKey = (consumer: string) => consumer.replace(/^@/, '').replace(/\//g, '__');

export function snapshotDigest(packages: Record<string, SnapshotEntry>): string {
  return `sha256-${sha256(stableStringify(packages))}`;
}

export function buildSnapshot(
  consumer: string,
  requests: Record<string, string>,
  resolved: ResolvedPackage[],
  revision: number,
  now = new Date(),
): DependencySnapshot {
  const packages: Record<string, SnapshotEntry> = {};
  for (const r of [...resolved].sort((a, b) => a.name.localeCompare(b.name))) {
    packages[r.name] = {
      version: r.version,
      integrity: r.metadata.integrity,
      tarball: r.metadata.tarball,
      direct: r.direct,
      requested: r.direct ? requests[r.name]! : r.constraints.map((c) => c.range).join(' '),
    };
  }
  return {
    schemaVersion: 1,
    consumer,
    revision,
    createdAt: now.toISOString(),
    requests: Object.fromEntries(Object.entries(requests).sort(([a], [b]) => a.localeCompare(b))),
    packages,
    digest: snapshotDigest(packages),
  };
}

export interface SnapshotChange {
  name: string;
  from?: string;
  to?: string;
  kind: 'added' | 'removed' | 'changed';
}

export function diffSnapshots(a: DependencySnapshot | null, b: DependencySnapshot | null): SnapshotChange[] {
  const pa = a?.packages ?? {};
  const pb = b?.packages ?? {};
  const names = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].sort();
  const out: SnapshotChange[] = [];
  for (const n of names) {
    const x = pa[n];
    const y = pb[n];
    if (x && !y) out.push({ name: n, from: x.version, kind: 'removed' });
    else if (!x && y) out.push({ name: n, to: y.version, kind: 'added' });
    else if (x && y && (x.version !== y.version || x.integrity !== y.integrity)) out.push({ name: n, from: x.version, to: y.version, kind: 'changed' });
  }
  return out;
}

/**
 * Per-consumer dependency snapshots with full history:
 *
 *   .piper/snapshots/<consumer>.json                     current
 *   .piper/snapshots/.history/<consumer>/<rev>.json      every revision
 *
 * Writes are atomic (temp file + rename) and history is written before the
 * current pointer, so an interruption never leaves a current snapshot that
 * has no history entry.
 */
export class SnapshotManager {
  constructor(readonly workspaceRoot: string) {}

  private currentFile(consumer: string) {
    return path.join(this.workspaceRoot, SNAPSHOT_DIR, `${fileKey(consumer)}.json`);
  }

  private historyDir(consumer: string) {
    return path.join(this.workspaceRoot, SNAPSHOT_DIR, '.history', fileKey(consumer));
  }

  async current(consumer: string): Promise<DependencySnapshot | null> {
    const f = this.currentFile(consumer);
    return (await exists(f)) ? readJson<DependencySnapshot>(f) : null;
  }

  async revisions(consumer: string): Promise<number[]> {
    try {
      const files = await fs.readdir(this.historyDir(consumer));
      return files
        .map((f) => /^(\d+)\.json$/.exec(f)?.[1])
        .filter((x): x is string => !!x)
        .map(Number)
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  async revision(consumer: string, revision: number): Promise<DependencySnapshot> {
    const f = path.join(this.historyDir(consumer), `${String(revision).padStart(6, '0')}.json`);
    if (!(await exists(f))) {
      const known = await this.revisions(consumer);
      throw new PiperError(`Snapshot revision ${revision} of ${consumer} does not exist. Known revisions: ${known.join(', ') || '(none)'}`);
    }
    return readJson<DependencySnapshot>(f);
  }

  async nextRevision(consumer: string): Promise<number> {
    const revs = await this.revisions(consumer);
    return (revs[revs.length - 1] ?? 0) + 1;
  }

  async write(snapshot: DependencySnapshot): Promise<void> {
    const hist = path.join(this.historyDir(snapshot.consumer), `${String(snapshot.revision).padStart(6, '0')}.json`);
    await writeJsonAtomic(hist, snapshot);
    await writeJsonAtomic(this.currentFile(snapshot.consumer), snapshot);
  }

  /** Recompute the digest and compare: detects hand edits. */
  verifyDigest(snapshot: DependencySnapshot): boolean {
    return snapshotDigest(snapshot.packages) === snapshot.digest;
  }

  async consumers(): Promise<string[]> {
    const dir = path.join(this.workspaceRoot, SNAPSHOT_DIR);
    if (!(await exists(dir))) return [];
    const out: string[] = [];
    for (const f of await fs.readdir(dir)) {
      if (!f.endsWith('.json')) continue;
      const s = await readJson<DependencySnapshot>(path.join(dir, f));
      out.push(s.consumer);
    }
    return out.sort();
  }
}
