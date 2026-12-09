import type { ExecutorContext } from '@nx/devkit';
import { createPiper } from '../../create-piper.js';
import { packageNameOf, run } from '../shared.js';

export interface SnapshotExecutorOptions {
  dryRun?: boolean;
}

/** `nx run app-a:piper-snapshot` — create or refresh the consumer's dependency snapshot. */
export default async function snapshotExecutor(options: SnapshotExecutorOptions, context: ExecutorContext) {
  return run(async () => {
    const piper = await createPiper(context.root);
    return piper.snapshot(await packageNameOf(context), options);
  });
}
