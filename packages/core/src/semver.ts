/**
 * Self-contained SemVer 2.0.0 engine (parse, compare, bump, ranges).
 * Kept dependency-free so @piper-dev/core has no runtime dependencies.
 *
 * Range syntax follows npm: exact, `=`, `>`, `>=`, `<`, `<=`, `^`, `~`,
 * `x`/`*` wildcards, hyphen ranges (`1.2.3 - 2.0.0`), space-separated AND
 * and `||` OR. As in npm, a prerelease version only satisfies a range if a
 * comparator in the same set has a prerelease on the same major.minor.patch.
 */
import type { BumpType } from './types.js';

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: (string | number)[];
  build: string[];
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function parse(input: string): SemVer | null {
  const m = SEMVER_RE.exec(input.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

export function valid(input: string): boolean {
  return parse(input) !== null;
}

function must(v: string | SemVer): SemVer {
  if (typeof v !== 'string') return v;
  const p = parse(v);
  if (!p) throw new TypeError(`Invalid semver version: "${v}"`);
  return p;
}

export function format(v: SemVer): string {
  let s = `${v.major}.${v.minor}.${v.patch}`;
  if (v.prerelease.length) s += `-${v.prerelease.join('.')}`;
  return s;
}

function cmpIdent(a: string | number, b: string | number): number {
  const an = typeof a === 'number';
  const bn = typeof b === 'number';
  if (an && bn) return (a as number) - (b as number);
  if (an) return -1;
  if (bn) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare by SemVer precedence. Build metadata is ignored. */
export function compare(a: string | SemVer, b: string | SemVer): number {
  const x = must(a);
  const y = must(b);
  if (x.major !== y.major) return Math.sign(x.major - y.major);
  if (x.minor !== y.minor) return Math.sign(x.minor - y.minor);
  if (x.patch !== y.patch) return Math.sign(x.patch - y.patch);
  if (!x.prerelease.length && !y.prerelease.length) return 0;
  if (!x.prerelease.length) return 1;
  if (!y.prerelease.length) return -1;
  const len = Math.max(x.prerelease.length, y.prerelease.length);
  for (let i = 0; i < len; i++) {
    if (x.prerelease[i] === undefined) return -1;
    if (y.prerelease[i] === undefined) return 1;
    const c = cmpIdent(x.prerelease[i]!, y.prerelease[i]!);
    if (c !== 0) return Math.sign(c);
  }
  return 0;
}

export const gt = (a: string, b: string) => compare(a, b) > 0;
export const lt = (a: string, b: string) => compare(a, b) < 0;
export const eq = (a: string, b: string) => compare(a, b) === 0;

export function sort(versions: string[]): string[] {
  return [...versions].sort(compare);
}

/** Bump a version. `preid` is used for pre* bumps (default `next`). */
export function inc(version: string, type: BumpType, preid = 'next'): string {
  const v = must(version);
  const pre = v.prerelease.length > 0;
  switch (type) {
    case 'major':
      // 2.0.0-next.1 -> 2.0.0 ; 1.4.2 -> 2.0.0
      if (pre && v.minor === 0 && v.patch === 0) return format({ ...v, prerelease: [] });
      return format({ ...v, major: v.major + 1, minor: 0, patch: 0, prerelease: [] });
    case 'minor':
      if (pre && v.patch === 0) return format({ ...v, prerelease: [] });
      return format({ ...v, minor: v.minor + 1, patch: 0, prerelease: [] });
    case 'patch':
      if (pre) return format({ ...v, prerelease: [] });
      return format({ ...v, patch: v.patch + 1, prerelease: [] });
    case 'premajor':
      return format({ ...v, major: v.major + 1, minor: 0, patch: 0, prerelease: [preid, 0] });
    case 'preminor':
      return format({ ...v, minor: v.minor + 1, patch: 0, prerelease: [preid, 0] });
    case 'prepatch':
      return format({ ...v, patch: v.patch + 1, prerelease: [preid, 0] });
    case 'prerelease': {
      if (!pre) return format({ ...v, patch: v.patch + 1, prerelease: [preid, 0] });
      const ids = [...v.prerelease];
      if (ids[0] !== preid) return format({ ...v, prerelease: [preid, 0] });
      const last = ids[ids.length - 1];
      if (typeof last === 'number') ids[ids.length - 1] = last + 1;
      else ids.push(0);
      return format({ ...v, prerelease: ids });
    }
  }
}

/** Classify the change between two versions. */
export function diff(from: string, to: string): 'major' | 'minor' | 'patch' | 'prerelease' | 'none' {
  const a = must(from);
  const b = must(to);
  if (compare(a, b) === 0) return 'none';
  if (a.major !== b.major) return 'major';
  if (a.minor !== b.minor) return 'minor';
  if (a.patch !== b.patch) return 'patch';
  return 'prerelease';
}

/** True if moving from `from` to `to` may contain breaking changes (SemVer rules, incl. 0.x). */
export function isBreaking(from: string, to: string): boolean {
  const a = must(from);
  const b = must(to);
  if (compare(b, a) <= 0) return false;
  if (a.major !== b.major) return true;
  if (a.major === 0 && a.minor !== b.minor) return true;
  if (a.major === 0 && a.minor === 0 && a.patch !== b.patch) return true;
  return b.prerelease.length > 0 && (a.major !== b.major || a.minor !== b.minor || a.patch !== b.patch);
}

// ---------------------------------------------------------------- ranges

interface Comparator {
  op: '<' | '<=' | '>' | '>=' | '=';
  v: SemVer;
}
type ComparatorSet = Comparator[];

const ANY: ComparatorSet = [{ op: '>=', v: { major: 0, minor: 0, patch: 0, prerelease: [], build: [] } }];

interface Partial3 {
  major?: number;
  minor?: number;
  patch?: number;
  prerelease: (string | number)[];
}

const PARTIAL_RE =
  /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parsePartial(s: string): Partial3 {
  const m = PARTIAL_RE.exec(s);
  if (!m) throw new TypeError(`Invalid version in range: "${s}"`);
  const num = (x: string | undefined) => (x === undefined || /^[xX*]$/.test(x) ? undefined : Number(x));
  const major = num(m[1]);
  const minor = major === undefined ? undefined : num(m[2]);
  const patch = minor === undefined ? undefined : num(m[3]);
  const prerelease = m[4] && patch !== undefined ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [];
  return { major, minor, patch, prerelease };
}

const sv = (major: number, minor: number, patch: number, prerelease: (string | number)[] = []): SemVer => ({
  major,
  minor,
  patch,
  prerelease,
  build: [],
});
// `<X.Y.Z-0` excludes every prerelease of X.Y.Z, matching npm.
const upper = (major: number, minor: number, patch: number): Comparator => ({ op: '<', v: sv(major, minor, patch, [0]) });

function expandCaret(p: Partial3): ComparatorSet {
  if (p.major === undefined) return ANY;
  const lo: Comparator = { op: '>=', v: sv(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease) };
  if (p.minor === undefined) return [lo, upper(p.major + 1, 0, 0)];
  if (p.major > 0) return [lo, upper(p.major + 1, 0, 0)];
  if (p.patch === undefined) return [lo, upper(0, p.minor + 1, 0)];
  if (p.minor > 0) return [lo, upper(0, p.minor + 1, 0)];
  return [lo, upper(0, 0, p.patch + 1)];
}

function expandTilde(p: Partial3): ComparatorSet {
  if (p.major === undefined) return ANY;
  const lo: Comparator = { op: '>=', v: sv(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease) };
  if (p.minor === undefined) return [lo, upper(p.major + 1, 0, 0)];
  return [lo, upper(p.major, p.minor + 1, 0)];
}

function expandPrimitive(op: string, p: Partial3): ComparatorSet {
  if (p.major === undefined) return op === '<' || op === '>' ? [{ op: '<', v: sv(0, 0, 0, [0]) }] : ANY;
  if (p.minor === undefined || p.patch === undefined) {
    // Partial version: 1.x, 1.2 etc.
    const lo = sv(p.major, p.minor ?? 0, 0);
    const hi = p.minor === undefined ? [p.major + 1, 0, 0] : [p.major, p.minor + 1, 0];
    switch (op) {
      case '':
      case '=':
        return [{ op: '>=', v: lo }, upper(hi[0]!, hi[1]!, hi[2]!)];
      case '>':
        return [{ op: '>=', v: sv(hi[0]!, hi[1]!, hi[2]!) }];
      case '>=':
        return [{ op: '>=', v: lo }];
      case '<':
        return [{ op: '<', v: sv(lo.major, lo.minor, 0, [0]) }];
      case '<=':
        return [upper(hi[0]!, hi[1]!, hi[2]!)];
    }
    throw new TypeError(`Unsupported operator "${op}"`);
  }
  const v = sv(p.major, p.minor, p.patch, p.prerelease);
  return [{ op: (op === '' ? '=' : op) as Comparator['op'], v }];
}

function parseSet(raw: string): ComparatorSet {
  const s = raw.trim();
  if (s === '' || s === '*' || s.toLowerCase() === 'x' || s === 'latest') return ANY;
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
  if (hyphen) {
    const a = parsePartial(hyphen[1]!);
    const b = parsePartial(hyphen[2]!);
    return [...expandPrimitive('>=', a), ...expandPrimitive('<=', b)];
  }
  // Allow "> 1.2.3" (space after operator).
  const tokens = s.replace(/(<=|>=|<|>|=|\^|~)\s+/g, '$1').split(/\s+/);
  const out: ComparatorSet = [];
  for (const t of tokens) {
    const m = /^(<=|>=|<|>|=|\^|~>?|)(.*)$/.exec(t)!;
    const op = m[1]!;
    const p = parsePartial(m[2]!);
    if (op === '^') out.push(...expandCaret(p));
    else if (op === '~' || op === '~>') out.push(...expandTilde(p));
    else out.push(...expandPrimitive(op, p));
  }
  return out;
}

export function parseRange(range: string): ComparatorSet[] {
  return range.split('||').map(parseSet);
}

export function validRange(range: string): boolean {
  try {
    parseRange(range);
    return true;
  } catch {
    return false;
  }
}

function test(c: Comparator, v: SemVer): boolean {
  const r = compare(v, c.v);
  switch (c.op) {
    case '=':
      return r === 0;
    case '<':
      return r < 0;
    case '<=':
      return r <= 0;
    case '>':
      return r > 0;
    case '>=':
      return r >= 0;
  }
}

function setSatisfied(set: ComparatorSet, v: SemVer): boolean {
  if (!set.every((c) => test(c, v))) return false;
  if (!v.prerelease.length) return true;
  // Prerelease opt-in: some comparator must carry a prerelease on the same tuple.
  return set.some(
    (c) =>
      c.v.prerelease.length > 0 &&
      !(c.op === '<' && c.v.prerelease.length === 1 && c.v.prerelease[0] === 0) &&
      c.v.major === v.major &&
      c.v.minor === v.minor &&
      c.v.patch === v.patch,
  );
}

export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  if (!v) return false;
  return parseRange(range).some((set) => setSatisfied(set, v));
}

export function maxSatisfying(versions: string[], range: string): string | null {
  const ok = versions.filter((v) => satisfies(v, range));
  return ok.length ? sort(ok)[ok.length - 1]! : null;
}
