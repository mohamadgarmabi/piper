/**
 * Deterministic npm-style tarballs (`package/<file>` entries, gzip).
 *
 * The same input files always produce byte-identical output: entries are
 * sorted, timestamps, uid/gid and owner names are fixed, and the gzip header
 * carries no mtime. That makes artifacts content-addressable and releases
 * reproducible.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const BLOCK = 512;
/** 1985-10-26T08:15:00Z — the fixed mtime npm uses for reproducible packs. */
const FIXED_MTIME = 499162500;

export interface TarEntry {
  path: string;
  data: Uint8Array;
  mode?: number;
}

function writeString(buf: Buffer, str: string, offset: number, length: number) {
  buf.write(str, offset, Math.min(Buffer.byteLength(str), length), 'utf8');
}

function writeOctal(buf: Buffer, value: number, offset: number, length: number) {
  writeString(buf, value.toString(8).padStart(length - 1, '0') + '\0', offset, length);
}

function header(name: string, size: number, mode: number): Buffer {
  const buf = Buffer.alloc(BLOCK, 0);
  let prefix = '';
  let n = name;
  if (Buffer.byteLength(n) > 100) {
    // ustar: split into prefix (155) / name (100) at a slash.
    const idx = n.lastIndexOf('/', n.length - 1 - 0);
    let cut = idx;
    while (cut > 0 && (Buffer.byteLength(n.slice(cut + 1)) > 100 || Buffer.byteLength(n.slice(0, cut)) > 155)) {
      cut = n.lastIndexOf('/', cut - 1);
    }
    if (cut <= 0) throw new Error(`Path too long for tar archive: ${name}`);
    prefix = n.slice(0, cut);
    n = n.slice(cut + 1);
  }
  writeString(buf, n, 0, 100);
  writeOctal(buf, mode, 100, 8);
  writeOctal(buf, 0, 108, 8); // uid
  writeOctal(buf, 0, 116, 8); // gid
  writeOctal(buf, size, 124, 12);
  writeOctal(buf, FIXED_MTIME, 136, 12);
  buf.fill(' ', 148, 156); // checksum placeholder
  buf.write('0', 156); // regular file
  writeString(buf, 'ustar\0', 257, 6);
  writeString(buf, '00', 263, 2);
  writeString(buf, prefix, 345, 155);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += buf[i]!;
  writeString(buf, sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return buf;
}

export function createTarball(entries: TarEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const chunks: Buffer[] = [];
  for (const e of sorted) {
    chunks.push(header(`package/${e.path}`, e.data.byteLength, e.mode ?? 0o644));
    chunks.push(Buffer.from(e.data));
    const pad = (BLOCK - (e.data.byteLength % BLOCK)) % BLOCK;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  // Node's gzip writes mtime=0 and a fixed OS byte, so output is deterministic.
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

export function readTarball(tgz: Uint8Array): TarEntry[] {
  const tar = gunzipSync(tgz);
  const out: TarEntry[] = [];
  let off = 0;
  while (off + BLOCK <= tar.length) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    const str = (s: number, l: number) => h.subarray(s, s + l).toString('utf8').replace(/\0.*$/s, '');
    const name = str(0, 100);
    const prefix = str(345, 155);
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const mode = parseInt(str(100, 8).trim() || '644', 8);
    const type = str(156, 1);
    off += BLOCK;
    const full = prefix ? `${prefix}/${name}` : name;
    if (type === '0' || type === '') {
      out.push({ path: full.replace(/^package\//, ''), data: tar.subarray(off, off + size), mode });
    }
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}

/** Extract a tarball produced by `createTarball` into `dest`, refusing path traversal. */
export async function extractTarball(tgz: Uint8Array, dest: string): Promise<void> {
  const root = path.resolve(dest);
  for (const e of readTarball(tgz)) {
    const target = path.resolve(root, e.path);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Refusing to extract entry outside destination: ${e.path}`);
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, e.data, { mode: e.mode ?? 0o644 });
  }
}
