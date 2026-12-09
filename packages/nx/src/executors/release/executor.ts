import type { ExecutorContext } from '@nx/devkit';
import type { BumpType } from '@piper-dev/core';
import { createPiper } from '../../create-piper.js';
import { packageNameOf, run } from '../shared.js';

export interface ReleaseExecutorOptions {
  bump?: BumpType;
  version?: string;
  preid?: string;
  approve?: boolean;
  dryRun?: boolean;
}

/** `nx run ui:piper-release --bump=minor` — pack the built package into the immutable store. */
export default async function releaseExecutor(options: ReleaseExecutorOptions, context: ExecutorContext) {
  return run(async () => {
    const piper = await createPiper(context.root);
    return piper.release(await packageNameOf(context), options);
  });
}
