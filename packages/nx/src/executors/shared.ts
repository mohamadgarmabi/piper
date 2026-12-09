import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ExecutorContext } from '@nx/devkit';
import { logger } from '@nx/devkit';
import type { ExecutionPlan } from '@piper-dev/core';
import { PiperError } from '@piper-dev/core';

/** Map the Nx project being executed to its package.json name (what Piper uses). */
export async function packageNameOf(context: ExecutorContext): Promise<string> {
  const project = context.projectName ? context.projectsConfigurations.projects[context.projectName] : undefined;
  if (!project) throw new PiperError('This executor must run for a project (nx run <project>:<target>)');
  const pkg = JSON.parse(await fs.readFile(path.join(context.root, project.root, 'package.json'), 'utf8')) as { name?: string };
  if (!pkg.name) throw new PiperError(`${project.root}/package.json has no "name"`);
  return pkg.name;
}

export function printPlan(plan: ExecutionPlan): void {
  logger.info(`${plan.dryRun ? '[dry-run] ' : ''}piper ${plan.command}`);
  for (const s of plan.steps) logger.info(`  ${s.action.padEnd(9)} ${s.target}${s.detail ? `  ${s.detail}` : ''}`);
  for (const w of plan.warnings) logger.warn(`  ! ${w}`);
}

export async function run(fn: () => Promise<ExecutionPlan>): Promise<{ success: boolean }> {
  try {
    printPlan(await fn());
    return { success: true };
  } catch (e) {
    logger.error((e as Error).message);
    if (e instanceof PiperError && e.hint) logger.error(`hint: ${e.hint}`);
    return { success: false };
  }
}
