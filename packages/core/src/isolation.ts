import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { exists, readJson, toPosix } from './fs-utils.js';
import type { WorkspaceProject } from './types.js';

export interface IsolationIssue {
  consumer: string;
  package: string;
  kind: 'tsconfig-path-alias' | 'workspace-symlink';
  message: string;
}

/** Strip // and /* *\/ comments and trailing commas so tsconfig files parse as JSON. */
function parseJsonc(text: string): unknown {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

interface TsConfig {
  extends?: string | string[];
  compilerOptions?: { paths?: Record<string, string[]> };
}

/** Effective `paths` for a tsconfig, following relative `extends` chains. */
async function effectivePaths(file: string, depth = 0): Promise<Record<string, string[]> | undefined> {
  if (depth > 10 || !(await exists(file))) return undefined;
  const cfg = parseJsonc(await fs.readFile(file, 'utf8')) as TsConfig;
  if (cfg.compilerOptions?.paths) return cfg.compilerOptions.paths;
  const parents = Array.isArray(cfg.extends) ? cfg.extends : cfg.extends ? [cfg.extends] : [];
  for (const p of parents.reverse()) {
    if (!p.startsWith('.')) continue; // package-based extends: out of scope
    const parent = path.resolve(path.dirname(file), p.endsWith('.json') ? p : `${p}.json`);
    const found = await effectivePaths(parent, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * Detect ways a consumer could bypass its snapshot and compile/run against
 * mutable workspace source:
 *  - TypeScript `paths` aliases (common in Nx: tsconfig.base.json) pointing at a package
 *  - node_modules entries that are symlinks into the workspace package directory
 */
export async function checkIsolation(
  workspaceRoot: string,
  consumer: WorkspaceProject,
  isolatedPackages: WorkspaceProject[],
): Promise<IsolationIssue[]> {
  const issues: IsolationIssue[] = [];
  const consumerDir = path.join(workspaceRoot, consumer.root);

  const tsconfigs = ['tsconfig.app.json', 'tsconfig.json'].map((f) => path.join(consumerDir, f));
  let paths: Record<string, string[]> | undefined;
  for (const f of tsconfigs) {
    paths = await effectivePaths(f);
    if (paths) break;
  }
  paths ??= (await effectivePaths(path.join(workspaceRoot, 'tsconfig.base.json'))) ?? undefined;

  for (const pkg of isolatedPackages) {
    const aliases = Object.keys(paths ?? {}).filter((k) => k === pkg.name || k.startsWith(`${pkg.name}/`));
    for (const alias of aliases) {
      issues.push({
        consumer: consumer.name,
        package: pkg.name,
        kind: 'tsconfig-path-alias',
        message: `TypeScript path alias "${alias}" -> ${paths![alias]!.join(', ')} resolves ${pkg.name} from source, bypassing the snapshot. Remove the alias for ${consumer.name} (e.g. override "paths" in ${toPosix(path.join(consumer.root, 'tsconfig.json'))}).`,
      });
    }

    // Walk up like Node's resolver and inspect the first node_modules hit.
    let dir = consumerDir;
    for (;;) {
      const candidate = path.join(dir, 'node_modules', pkg.name);
      let stat;
      try {
        stat = await fs.lstat(candidate);
      } catch {
        stat = null;
      }
      if (stat) {
        if (stat.isSymbolicLink()) {
          const real = await fs.realpath(candidate).catch(() => '');
          const pkgDir = path.join(workspaceRoot, pkg.root);
          if (real === pkgDir || real.startsWith(pkgDir + path.sep)) {
            issues.push({
              consumer: consumer.name,
              package: pkg.name,
              kind: 'workspace-symlink',
              message: `${toPosix(path.relative(workspaceRoot, candidate))} is a symlink to workspace source ${pkg.root}. Run the package manager install after "piper install" so the snapshot artifact is used.`,
            });
          }
        }
        break;
      }
      if (dir === workspaceRoot || path.dirname(dir) === dir) break;
      dir = path.dirname(dir);
    }
  }
  return issues;
}

export async function readPackageJsonVersion(dir: string): Promise<string | undefined> {
  const f = path.join(dir, 'package.json');
  return (await exists(f)) ? (await readJson<{ version?: string }>(f)).version : undefined;
}
