import * as path from 'node:path';
import { ConfigError } from './errors.js';
import { exists, readJson } from './fs-utils.js';
import type { DependencyMode, PiperConfig, ProjectOverride } from './types.js';

export const CONFIG_FILE = 'piper.json';

export const DEFAULT_CONFIG: PiperConfig = {
  $schema: './node_modules/@piper-dev/nx/schema.json',
  versioning: { strategy: 'independent', source: 'cli' },
  packages: { include: ['packages/*', 'libs/*'], exclude: [] },
  consumers: { include: ['apps/*'], exclude: [], dependencyMode: 'snapshot' },
  release: { channels: ['dev', 'staging', 'production'], autoPublish: false },
  policies: { breakingChanges: 'require-approval', updateDependents: 'manual' },
  packageManager: 'auto',
  projects: {},
};

const MODES: DependencyMode[] = ['linked', 'snapshot', 'registry'];

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function oneOf(issues: string[], where: string, v: unknown, allowed: readonly string[]) {
  if (v !== undefined && !allowed.includes(v as string)) {
    issues.push(`${where} must be one of ${allowed.map((a) => `"${a}"`).join(', ')} (got ${JSON.stringify(v)})`);
  }
}

function globs(issues: string[], where: string, v: unknown) {
  if (v !== undefined && !isStrArr(v)) issues.push(`${where} must be an array of glob strings, e.g. ["packages/*"]`);
}

/** Validate raw JSON and return a list of human-readable, actionable issues. */
export function validateConfig(raw: unknown): string[] {
  const issues: string[] = [];
  if (!isObj(raw)) return ['piper.json must contain a JSON object'];
  const known = ['$schema', 'versioning', 'packages', 'consumers', 'release', 'policies', 'packageManager', 'projects'];
  for (const k of Object.keys(raw)) {
    if (!known.includes(k)) issues.push(`Unknown top-level key "${k}". Allowed keys: ${known.join(', ')}`);
  }
  const section = (k: string) => {
    const v = raw[k];
    if (v !== undefined && !isObj(v)) {
      issues.push(`"${k}" must be an object`);
      return {} as Json;
    }
    return (v ?? {}) as Json;
  };
  const versioning = section('versioning');
  oneOf(issues, 'versioning.strategy', versioning.strategy, ['independent']);
  oneOf(issues, 'versioning.source', versioning.source, ['version-plans', 'cli']);

  const packages = section('packages');
  globs(issues, 'packages.include', packages.include);
  globs(issues, 'packages.exclude', packages.exclude);

  const consumers = section('consumers');
  globs(issues, 'consumers.include', consumers.include);
  globs(issues, 'consumers.exclude', consumers.exclude);
  oneOf(issues, 'consumers.dependencyMode', consumers.dependencyMode, MODES);

  const release = section('release');
  if (release.channels !== undefined && (!isStrArr(release.channels) || release.channels.length === 0)) {
    issues.push('release.channels must be a non-empty array of channel names, e.g. ["dev", "production"]');
  }
  if (release.autoPublish !== undefined && typeof release.autoPublish !== 'boolean') {
    issues.push('release.autoPublish must be true or false');
  }
  if (release.registry !== undefined && typeof release.registry !== 'string') issues.push('release.registry must be a string');

  const policies = section('policies');
  oneOf(issues, 'policies.breakingChanges', policies.breakingChanges, ['allow', 'require-approval', 'deny']);
  oneOf(issues, 'policies.updateDependents', policies.updateDependents, ['manual']);

  oneOf(issues, 'packageManager', raw.packageManager, ['npm', 'pnpm', 'auto']);

  const projects = section('projects');
  for (const [name, o] of Object.entries(projects)) {
    if (!isObj(o)) {
      issues.push(`projects["${name}"] must be an object`);
      continue;
    }
    oneOf(issues, `projects["${name}"].dependencyMode`, o.dependencyMode, MODES);
    if (o.outputPath !== undefined && typeof o.outputPath !== 'string') issues.push(`projects["${name}"].outputPath must be a string`);
    if (o.policies !== undefined) {
      if (!isObj(o.policies)) issues.push(`projects["${name}"].policies must be an object`);
      else oneOf(issues, `projects["${name}"].policies.breakingChanges`, o.policies.breakingChanges, ['allow', 'require-approval', 'deny']);
    }
  }
  return issues;
}

/** Merge user config over defaults (one level deep per section). */
export function resolveConfig(raw: Partial<PiperConfig> = {}): PiperConfig {
  const d = DEFAULT_CONFIG;
  return {
    $schema: raw.$schema ?? d.$schema,
    versioning: { ...d.versioning, ...raw.versioning },
    packages: { ...d.packages, ...raw.packages },
    consumers: { ...d.consumers, ...raw.consumers },
    release: { ...d.release, ...raw.release },
    policies: { ...d.policies, ...raw.policies },
    packageManager: raw.packageManager ?? d.packageManager,
    projects: { ...raw.projects },
  };
}

export async function loadConfig(workspaceRoot: string): Promise<PiperConfig> {
  const file = path.join(workspaceRoot, CONFIG_FILE);
  if (!(await exists(file))) return resolveConfig();
  const raw = await readJson<unknown>(file);
  const issues = validateConfig(raw);
  if (issues.length) throw new ConfigError(issues);
  return resolveConfig(raw as Partial<PiperConfig>);
}

export function projectOverride(config: PiperConfig, project: string): ProjectOverride {
  return config.projects[project] ?? {};
}

export function dependencyModeFor(config: PiperConfig, consumer: string): DependencyMode {
  return projectOverride(config, consumer).dependencyMode ?? config.consumers.dependencyMode;
}

export function breakingPolicyFor(config: PiperConfig, project: string): PiperConfig['policies']['breakingChanges'] {
  return projectOverride(config, project).policies?.breakingChanges ?? config.policies.breakingChanges;
}

/** Config written by `piper init` — only what differs from defaults plus the essentials. */
export function initialConfig(opts: { packages?: string[]; consumers?: string[] } = {}): Partial<PiperConfig> {
  return {
    $schema: DEFAULT_CONFIG.$schema,
    versioning: { strategy: 'independent', source: 'cli' },
    packages: { include: opts.packages ?? DEFAULT_CONFIG.packages.include, exclude: [] },
    consumers: { include: opts.consumers ?? DEFAULT_CONFIG.consumers.include, exclude: [], dependencyMode: 'snapshot' },
    release: { channels: ['dev', 'staging', 'production'], autoPublish: false },
    policies: { breakingChanges: 'require-approval', updateDependents: 'manual' },
  };
}
