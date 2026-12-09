import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ApplySnapshotInput, ManifestChange, PackageManagerAdapter } from '@piper-dev/core';
import { dependencyModeFor, exists, loadConfig } from '@piper-dev/core';
import { rewriteManifest, tarballSpec } from './manifest.js';

export { rewriteManifest, tarballSpec, isPiperSpec } from './manifest.js';

interface NpmLock {
  packages?: Record<string, { resolved?: string; integrity?: string; version?: string }>;
}

export class NpmAdapter implements PackageManagerAdapter {
  readonly name = 'npm';

  async detect(root: string): Promise<boolean> {
    return exists(path.join(root, 'package-lock.json'));
  }

  async applySnapshot(input: ApplySnapshotInput): Promise<ManifestChange[]> {
    const mode = dependencyModeFor(await loadConfig(input.workspaceRoot), input.consumer.name);
    return rewriteManifest(input, (_name, entry, consumerDir) =>
      mode === 'registry' ? entry.version : tarballSpec(entry, input.workspaceRoot, consumerDir),
    );
  }

  async verifyLockfile(input: ApplySnapshotInput): Promise<string[]> {
    const lockFile = path.join(input.workspaceRoot, 'package-lock.json');
    if (!(await exists(lockFile))) return [`${input.consumer.name}: package-lock.json not found; run \`npm install\``];
    const lock = JSON.parse(await fs.readFile(lockFile, 'utf8')) as NpmLock;
    const entries = Object.entries(lock.packages ?? {});
    const problems: string[] = [];
    for (const [name, snap] of Object.entries(input.snapshot.packages)) {
      const file = path.posix.basename(snap.tarball);
      // Prefer the consumer-local install location, then the hoisted one.
      const candidates = entries.filter(([key, v]) => key.endsWith(`node_modules/${name}`) && v.resolved?.endsWith(file));
      if (!candidates.length) {
        problems.push(`${input.consumer.name}: package-lock.json has no entry for ${name}@${snap.version} (${file}); run \`npm install\``);
        continue;
      }
      if (!candidates.some(([, v]) => v.integrity === snap.integrity)) {
        problems.push(`${input.consumer.name}: package-lock.json integrity for ${name}@${snap.version} does not match the snapshot`);
      }
    }
    return problems;
  }

  installCommand(): string[] {
    return ['npm', 'install'];
  }
}

export default NpmAdapter;
