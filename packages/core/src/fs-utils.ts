import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, constants as fsc } from 'node:fs';
import * as path from 'node:path';

export const toPosix = (p: string) => p.split(path.sep).join('/');

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function readJson<T>(file: string): Promise<T> {
  const text = await fs.readFile(file, 'utf8');
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`Could not parse JSON in ${file}: ${(e as Error).message}`);
  }
}

/** Stable JSON: keys sorted recursively, 2-space indent, trailing newline. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/**
 * Write a file atomically: write to a temp file in the same directory, fsync,
 * then rename over the target. Readers never observe a partially written file,
 * and an interrupted process leaves the previous version intact.
 */
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
}

export const writeJsonAtomic = (file: string, value: unknown) => writeFileAtomic(file, stableStringify(value));

/** Write a file only if it does not exist yet (used for immutable artifacts). */
export async function writeFileExclusive(file: string, data: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data);
  try {
    // link() fails with EEXIST if the target exists: no overwrite race.
    await fs.link(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export interface Lock {
  release(): Promise<void>;
}

/**
 * Cross-process advisory lock based on exclusive file creation. Stale locks
 * (older than `staleMs`, or whose owning pid is gone) are reclaimed.
 */
export async function acquireLock(lockFile: string, { timeoutMs = 30_000, staleMs = 10 * 60_000 } = {}): Promise<Lock> {
  await fs.mkdir(path.dirname(lockFile), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      const h = await fs.open(lockFile, fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY);
      await h.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      await h.close();
      return { release: () => fs.rm(lockFile, { force: true }) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (await isStale(lockFile, staleMs)) {
        await fs.rm(lockFile, { force: true });
        continue;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for lock ${lockFile}. If no other Piper process is running, delete it.`);
      }
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
    }
  }
}

async function isStale(lockFile: string, staleMs: number): Promise<boolean> {
  try {
    const stat = await fs.stat(lockFile);
    if (Date.now() - stat.mtimeMs > staleMs) return true;
    const { pid } = JSON.parse(await fs.readFile(lockFile, 'utf8')) as { pid: number };
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ESRCH';
    }
  } catch {
    return false;
  }
}

export async function withLock<T>(lockFile: string, fn: () => Promise<T>): Promise<T> {
  const lock = await acquireLock(lockFile);
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export const sri512 = (data: Uint8Array) => `sha512-${createHash('sha512').update(data).digest('base64')}`;

/** List files under `dir` recursively (POSIX relative paths, sorted). */
export async function listFiles(dir: string, ignore: (rel: string) => boolean = () => false): Promise<string[]> {
  const out: string[] = [];
  async function walk(abs: string, rel: string) {
    const entries = await fs.readdir(abs, { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (ignore(r)) continue;
      if (e.isDirectory()) await walk(path.join(abs, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  }
  await walk(dir, '');
  return out.sort();
}

/**
 * Minimal glob for workspace patterns: `*` matches within a single path
 * segment, `**` matches any number of segments.
 */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  const g = glob.replace(/\/+$/, '');
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(p: string, globs: string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(p));
}
