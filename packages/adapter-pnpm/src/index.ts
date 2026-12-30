import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ApplySnapshotInput, ManifestChange, PackageManagerAdapter } from '@piper-dev/core';
import { dependencyModeFor, exists, loadConfig } from '@piper-dev/core';
import { rewriteManifest, tarballSpec } from '@piper-dev/adapter-npm';

/**
 * pnpm adapter. Manifests are rewritten exactly like npm (file: tarballs),
 * which pnpm installs as real package directories in its content-addressable
 * store rather than workspace links.
 *
 * Lockfile verification is text-based (no YAML parser dependency): it checks
 * that pnpm-lock.yaml references each snapshot tarball together with its
 * integrity hash.
 */
export class PnpmAdapter implements PackageManagerAdapter {
  readonly name = 'pnpm';

  async detect(root: string): Promise<boolean> {
    return (await exists(path.join(root, 'pnpm-lock.yaml'))) || (await exists(path.join(root, 'pnpm-workspace.yaml')));
  }

  async applySnapshot(input: ApplySnapshotInput): Promise<ManifestChange[]> {
    const mode = dependencyModeFor(await loadConfig(input.workspaceRoot), input.consumer.name);
    return rewriteManifest(input, (_name, entry, consumerDir) =>
      mode === 'registry' ? entry.version : tarballSpec(entry, input.workspaceRoot, consumerDir),
    );
  }

  async verifyLockfile(input: ApplySnapshotInput): Promise<string[]> {
    const lockFile = path.join(input.workspaceRoot, 'pnpm-lock.yaml');
    if (!(await exists(lockFile))) return [`${input.consumer.name}: pnpm-lock.yaml not found; run \`pnpm install\``];
    const text = await fs.readFile(lockFile, 'utf8');
    const problems: string[] = [];
    for (const [name, snap] of Object.entries(input.snapshot.packages)) {
      const file = path.posix.basename(snap.tarball);
      if (!text.includes(file)) {
        problems.push(`${input.consumer.name}: pnpm-lock.yaml does not reference ${name}@${snap.version} (${file}); run \`pnpm install\``);
      } else if (!text.includes(snap.integrity)) {
        problems.push(`${input.consumer.name}: pnpm-lock.yaml integrity for ${name}@${snap.version} does not match the snapshot`);
      }
    }
    return problems;
  }

  installCommand(): string[] {
    return ['pnpm', 'install'];
  }
}

export default PnpmAdapter;
