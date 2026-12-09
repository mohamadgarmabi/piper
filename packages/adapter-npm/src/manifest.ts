import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ApplySnapshotInput, ManifestChange } from '@piper-dev/core';
import { toPosix, writeFileAtomic } from '@piper-dev/core';

const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
type Field = (typeof FIELDS)[number];
type Manifest = Partial<Record<Field, Record<string, string>>> & Record<string, unknown>;

/** True if a dependency spec points at the Piper store (i.e. Piper manages it). */
export const isPiperSpec = (spec: string | undefined) => !!spec && spec.startsWith('file:') && spec.includes('.piper/store/');

/**
 * Shared manifest rewriting for npm-compatible package managers.
 *
 * In `snapshot` mode every package in the snapshot closure (direct and
 * transitive) becomes a `file:` dependency on its immutable tarball. Tarball
 * dependencies are extracted as real directories, never symlinked to
 * workspace source. Transitive packages are flattened into the consumer's
 * manifest because artifacts do not list internal deps for the package manager.
 *
 * In `registry` mode the exact version is written instead.
 */
export async function rewriteManifest(
  input: ApplySnapshotInput,
  render: (name: string, entry: { version: string; tarball: string }, consumerDir: string) => string,
): Promise<ManifestChange[]> {
  const consumerDir = path.join(input.workspaceRoot, input.consumer.root);
  const file = path.join(consumerDir, 'package.json');
  const text = await fs.readFile(file, 'utf8');
  const manifest = JSON.parse(text) as Manifest;
  const indent = /^(\s+)"/m.exec(text)?.[1] ?? '  ';
  const rel = toPosix(path.relative(input.workspaceRoot, file));
  const changes: ManifestChange[] = [];

  const fieldOf = (name: string): Field | undefined => FIELDS.find((f) => manifest[f]?.[name] !== undefined);
  const wanted = input.snapshot.packages;

  for (const [name, entry] of Object.entries(wanted)) {
    const field = fieldOf(name) ?? 'dependencies';
    manifest[field] ??= {};
    const from = manifest[field]![name];
    const to = render(name, entry, consumerDir);
    if (from !== to) {
      manifest[field]![name] = to;
      changes.push({ file: rel, dependency: name, from, to });
    }
  }
  // Drop Piper-managed entries that are no longer part of the snapshot.
  for (const f of FIELDS) {
    for (const [name, spec] of Object.entries(manifest[f] ?? {})) {
      if (!(name in wanted) && isPiperSpec(spec)) {
        delete manifest[f]![name];
        changes.push({ file: rel, dependency: name, from: spec, to: undefined });
      }
    }
  }
  for (const f of FIELDS) {
    if (manifest[f]) manifest[f] = Object.fromEntries(Object.entries(manifest[f]!).sort(([a], [b]) => a.localeCompare(b)));
  }

  if (changes.length && !input.dryRun) {
    await writeFileAtomic(file, JSON.stringify(manifest, null, indent) + (text.endsWith('\n') ? '\n' : ''));
  }
  return changes;
}

export function tarballSpec(entry: { tarball: string }, workspaceRoot: string, consumerDir: string): string {
  const relPath = toPosix(path.relative(consumerDir, path.join(workspaceRoot, entry.tarball)));
  return `file:${relPath.startsWith('.') ? relPath : `./${relPath}`}`;
}
