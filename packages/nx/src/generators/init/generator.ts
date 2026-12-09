import type { Tree } from '@nx/devkit';
import { formatFiles, logger, readNxJson, updateNxJson, writeJson } from '@nx/devkit';
import { CONFIG_FILE, initialConfig } from '@piper-dev/core';

export interface InitGeneratorSchema {
  packages?: string[];
  consumers?: string[];
  skipFormat?: boolean;
}

const PLUGIN = '@piper-dev/nx/plugin';

/**
 * `nx g @piper-dev/nx:init`
 *  - writes piper.json with sensible defaults (detects libs/ vs packages/)
 *  - registers the inference plugin in nx.json
 *  - ignores Piper's temp/lock files; the store and snapshots are meant to be committed
 */
export async function initGenerator(tree: Tree, schema: InitGeneratorSchema = {}) {
  if (!tree.exists(CONFIG_FILE)) {
    const packages = schema.packages ?? [tree.exists('packages') ? 'packages/*' : null, tree.exists('libs') ? 'libs/*' : null].filter((x): x is string => !!x);
    writeJson(tree, CONFIG_FILE, initialConfig({ packages: packages.length ? packages : undefined, consumers: schema.consumers }));
  } else {
    logger.info(`${CONFIG_FILE} already exists; leaving it unchanged.`);
  }

  const nxJson = readNxJson(tree);
  if (nxJson) {
    const plugins = nxJson.plugins ?? [];
    if (!plugins.some((p) => (typeof p === 'string' ? p : p.plugin) === PLUGIN)) {
      nxJson.plugins = [...plugins, PLUGIN];
      updateNxJson(tree, nxJson);
    }
  }

  const ignore = tree.exists('.gitignore') ? tree.read('.gitignore', 'utf-8') ?? '' : '';
  const lines = ['.piper/tmp/', '.piper/lock'].filter((l) => !ignore.split('\n').includes(l));
  if (lines.length) tree.write('.gitignore', `${ignore}${ignore && !ignore.endsWith('\n') ? '\n' : ''}\n# Piper\n${lines.join('\n')}\n`);

  if (!schema.skipFormat) await formatFiles(tree);
  return () => {
    logger.info('Piper initialised. Next steps:');
    logger.info('  1. Release each package once:   npx piper release <package>');
    logger.info('  2. Snapshot every application:  npx piper snapshot');
    logger.info('  3. Install:                     npm install (or pnpm install)');
  };
}

export default initGenerator;
