import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { CreateNodesResultV2, CreateNodesV2, TargetConfiguration } from '@nx/devkit';
import { CONFIG_FILE, loadConfig, matchesAny } from '@piper-dev/core';

export interface PiperPluginOptions {
  releaseTargetName?: string;
  snapshotTargetName?: string;
}

/**
 * Infers Piper targets so releases and snapshots run through Nx task
 * orchestration (dependsOn, caching of the build, affected) instead of
 * Piper reimplementing any of it:
 *
 *   <package>:piper-release   -> @piper-dev/nx:release  (dependsOn: build)
 *   <consumer>:piper-snapshot -> @piper-dev/nx:snapshot
 *
 * Release and snapshot targets are never cached: they write to .piper/.
 */
export const createNodesV2: CreateNodesV2<PiperPluginOptions> = [
  '**/package.json',
  async (files, options, context): Promise<CreateNodesResultV2> => {
    const root = context.workspaceRoot;
    try {
      await fs.access(path.join(root, CONFIG_FILE));
    } catch {
      return []; // Piper not initialised in this workspace
    }
    const config = await loadConfig(root);
    const releaseTarget = options?.releaseTargetName ?? 'piper-release';
    const snapshotTarget = options?.snapshotTargetName ?? 'piper-snapshot';
    const results: CreateNodesResultV2 = [];

    for (const file of files) {
      const projectRoot = path.posix.dirname(file.replace(/\\/g, '/'));
      if (projectRoot === '.') continue;
      const isPackage = matchesAny(projectRoot, config.packages.include) && !matchesAny(projectRoot, config.packages.exclude);
      const isConsumer = matchesAny(projectRoot, config.consumers.include) && !matchesAny(projectRoot, config.consumers.exclude);
      if (!isPackage && !isConsumer) continue;

      const targets: Record<string, TargetConfiguration> = {};
      if (isPackage) {
        targets[releaseTarget] = {
          executor: '@piper-dev/nx:release',
          dependsOn: ['build'],
          cache: false,
          options: {},
        };
      }
      if (isConsumer) {
        targets[snapshotTarget] = { executor: '@piper-dev/nx:snapshot', cache: false, options: {} };
      }
      results.push([file, { projects: { [projectRoot]: { targets } } }]);
    }
    return results;
  },
];
