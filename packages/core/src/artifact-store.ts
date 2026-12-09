import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { IntegrityError, PiperError } from './errors.js';
import { exists, listFiles, matchesAny, readJson, sha256, sri512, toPosix, writeFileExclusive, writeJsonAtomic } from './fs-utils.js';
import * as semver from './semver.js';
import { createTarball, type TarEntry } from './tarball.js';
import type { ArtifactMetadata } from './types.js';
import { DEP_FIELDS, type PackageJson } from './workspace.js';

export const PIPER_DIR = '.piper';
export const STORE_DIR = `${PIPER_DIR}/store`;

const ALWAYS_IGNORED = ['node_modules', '.git', '.piper', '.nx', 'tsconfig.tsbuildinfo'];

export function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`;
}

export interface PackInput {
  /** Package name. */
  name: string;
  version: string;
  /** Absolute directory to pack. */
  sourceDir: string;
  /** Resolved ranges for internal (Piper-managed) dependencies. */
  internalDependencies: Record<string, string>;
}

export interface PackResult {
  tarball: Buffer;
  metadata: Omit<ArtifactMetadata, 'createdAt'>;
}

/**
 * Local, content-addressed, append-only artifact store:
 *
 *   .piper/store/<name>/<version>/<name>-<version>.tgz
 *   .piper/store/<name>/<version>/metadata.json
 *
 * metadata.json is written last and acts as the commit marker: a version
 * directory without it is an interrupted release and is ignored/cleaned.
 */
export class ArtifactStore {
  constructor(readonly workspaceRoot: string) {}

  private dir(name: string, version?: string) {
    return path.join(this.workspaceRoot, STORE_DIR, name, ...(version ? [version] : []));
  }

  /** Pack a directory into a deterministic tarball. Does not touch the store. */
  async pack(input: PackInput): Promise<PackResult> {
    const pkgFile = path.join(input.sourceDir, 'package.json');
    if (!(await exists(pkgFile))) {
      throw new PiperError(`No package.json in ${input.sourceDir}`, undefined, 'Build the package first, or set "outputPath" for it in piper.json.');
    }
    const pkg = await readJson<PackageJson>(pkgFile);
    const files = await selectFiles(input.sourceDir, pkg);

    // Rewrite the manifest: concrete version, internal deps moved out of the
    // package manager's view (Piper resolves them; see docs/dependency-modes.md).
    const manifest: PackageJson = { ...pkg, version: input.version };
    const external: Record<string, string> = {};
    for (const field of DEP_FIELDS) {
      const deps = { ...(pkg[field] ?? {}) };
      for (const n of Object.keys(deps)) {
        if (n in input.internalDependencies) delete deps[n];
        else if (field === 'dependencies') external[n] = deps[n]!;
      }
      if (pkg[field]) manifest[field] = deps;
    }
    delete manifest.devDependencies;
    manifest.piper = { dependencies: sortRecord(input.internalDependencies) };

    const entries: TarEntry[] = [];
    for (const rel of files) {
      if (rel === 'package.json') continue;
      const stat = await fs.stat(path.join(input.sourceDir, rel));
      entries.push({
        path: rel,
        data: await fs.readFile(path.join(input.sourceDir, rel)),
        mode: stat.mode & 0o111 ? 0o755 : 0o644,
      });
    }
    entries.push({ path: 'package.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') });

    const tarball = createTarball(entries);
    return {
      tarball,
      metadata: {
        name: input.name,
        version: input.version,
        integrity: sri512(tarball),
        sha256: sha256(tarball),
        tarball: toPosix(path.join(STORE_DIR, input.name, input.version, tarballName(input.name, input.version))),
        dependencies: sortRecord(input.internalDependencies),
        externalDependencies: sortRecord(external),
        fileCount: entries.length,
      },
    };
  }

  /**
   * Store a packed artifact. Idempotent for identical content; refuses to
   * replace an existing version with different bytes (immutability).
   */
  async put(packed: PackResult, now = new Date()): Promise<ArtifactMetadata> {
    const { name, version } = packed.metadata;
    const existing = await this.get(name, version);
    if (existing) {
      if (existing.sha256 === packed.metadata.sha256) return existing;
      throw new IntegrityError(`${name}@${version} already exists in the store with different content. Artifacts are immutable — release a new version instead.`);
    }
    const dir = this.dir(name, version);
    const tgzPath = path.join(dir, tarballName(name, version));
    if (await exists(tgzPath)) await fs.rm(tgzPath); // leftover from an interrupted release (no metadata)
    await writeFileExclusive(tgzPath, packed.tarball);
    const metadata: ArtifactMetadata = { ...packed.metadata, createdAt: now.toISOString() };
    await writeJsonAtomic(path.join(dir, 'metadata.json'), metadata);
    return metadata;
  }

  async get(name: string, version: string): Promise<ArtifactMetadata | null> {
    const file = path.join(this.dir(name, version), 'metadata.json');
    return (await exists(file)) ? readJson<ArtifactMetadata>(file) : null;
  }

  async require(name: string, version: string): Promise<ArtifactMetadata> {
    const m = await this.get(name, version);
    if (!m) throw new PiperError(`${name}@${version} is not in the store`, undefined, `Run "piper release ${name}" or check "piper status".`);
    return m;
  }

  /** Committed versions of a package, ascending. */
  async versions(name: string): Promise<string[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir(name));
    } catch {
      return [];
    }
    const ok: string[] = [];
    for (const v of entries) {
      if (semver.valid(v) && (await exists(path.join(this.dir(name, v), 'metadata.json')))) ok.push(v);
    }
    return semver.sort(ok);
  }

  async latest(name: string, { includePrerelease = false } = {}): Promise<string | null> {
    const vs = (await this.versions(name)).filter((v) => includePrerelease || !semver.parse(v)!.prerelease.length);
    return vs.length ? vs[vs.length - 1]! : null;
  }

  async readTarball(meta: ArtifactMetadata): Promise<Buffer> {
    return fs.readFile(path.join(this.workspaceRoot, meta.tarball));
  }

  /** Re-hash the tarball and compare with recorded integrity. */
  async verify(name: string, version: string): Promise<ArtifactMetadata> {
    const meta = await this.require(name, version);
    let data: Buffer;
    try {
      data = await this.readTarball(meta);
    } catch {
      throw new IntegrityError(`Tarball for ${name}@${version} is missing (${meta.tarball})`);
    }
    if (sri512(data) !== meta.integrity || sha256(data) !== meta.sha256) {
      throw new IntegrityError(`Integrity check failed for ${name}@${version}: tarball content does not match metadata.json`);
    }
    return meta;
  }

  /** Remove version directories left behind by interrupted releases. Returns what was removed. */
  async recoverIncomplete(): Promise<string[]> {
    const root = path.join(this.workspaceRoot, STORE_DIR);
    if (!(await exists(root))) return [];
    const removed: string[] = [];
    for (const name of await packageNames(root)) {
      for (const v of await fs.readdir(path.join(root, name))) {
        const dir = path.join(root, name, v);
        if (!(await exists(path.join(dir, 'metadata.json')))) {
          await fs.rm(dir, { recursive: true, force: true });
          removed.push(`${name}@${v}`);
        }
      }
    }
    return removed;
  }

  async packages(): Promise<string[]> {
    const root = path.join(this.workspaceRoot, STORE_DIR);
    return (await exists(root)) ? packageNames(root) : [];
  }
}

async function packageNames(storeRoot: string): Promise<string[]> {
  const names: string[] = [];
  for (const e of await fs.readdir(storeRoot, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('@')) {
      for (const s of await fs.readdir(path.join(storeRoot, e.name))) names.push(`${e.name}/${s}`);
    } else names.push(e.name);
  }
  return names.sort();
}

function sortRecord(r: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
}

/** npm-like file selection: honour `files`, always include package.json/README/LICENSE. */
async function selectFiles(dir: string, pkg: PackageJson): Promise<string[]> {
  const all = await listFiles(dir, (rel) => ALWAYS_IGNORED.some((i) => rel === i || rel.startsWith(`${i}/`) || rel.endsWith(`/${i}`)));
  if (!pkg.files?.length) return all;
  const patterns = pkg.files.flatMap((f) => {
    const clean = f.replace(/^\.\//, '').replace(/\/$/, '');
    return [clean, `${clean}/**`];
  });
  return all.filter((rel) => rel === 'package.json' || /^(readme|license|licence)(\..*)?$/i.test(rel) || matchesAny(rel, patterns));
}
