import { ResolutionError } from './errors.js';
import * as semver from './semver.js';
import type { ArtifactMetadata } from './types.js';

/** What the resolver needs from storage. ArtifactStore satisfies it. */
export interface ArtifactSource {
  versions(name: string): Promise<string[]>;
  get(name: string, version: string): Promise<ArtifactMetadata | null>;
}

export interface Constraint {
  range: string;
  /** Who asked: the consumer name, or `pkg@version` for transitive constraints. */
  from: string;
}

export interface ResolvedPackage {
  name: string;
  version: string;
  metadata: ArtifactMetadata;
  direct: boolean;
  constraints: Constraint[];
}

export interface ResolveInput {
  consumer: string;
  /** Direct requests: name -> exact version or range. */
  requests: Record<string, string>;
  /** Versions to keep if they still satisfy every constraint (minimal-change upgrades). */
  locked?: Record<string, string>;
}

/**
 * Deterministic dependency resolution over immutable artifacts.
 *
 * Each package resolves to exactly one version per consumer (a flat closure),
 * which keeps the consumer's runtime graph unambiguous. Selection prefers a
 * locked version when it still satisfies all constraints, otherwise the highest
 * satisfying version. Resolution iterates to a fixed point because choosing a
 * version can add constraints on others.
 */
export async function resolve(source: ArtifactSource, input: ResolveInput): Promise<ResolvedPackage[]> {
  const versionCache = new Map<string, string[]>();
  const metaCache = new Map<string, ArtifactMetadata>();
  const versionsOf = async (n: string) => {
    if (!versionCache.has(n)) versionCache.set(n, await source.versions(n));
    return versionCache.get(n)!;
  };
  const metaOf = async (n: string, v: string) => {
    const key = `${n}@${v}`;
    if (!metaCache.has(key)) {
      const m = await source.get(n, v);
      if (!m) throw new ResolutionError(`Missing artifact metadata for ${key}`);
      metaCache.set(key, m);
    }
    return metaCache.get(key)!;
  };

  for (const [name, range] of Object.entries(input.requests)) {
    if (!semver.validRange(range)) throw new ResolutionError(`Invalid version or range "${range}" for ${name}`);
  }

  // Backtracking search: when a transitive constraint makes a package
  // unsatisfiable, branch on excluding each package version that introduced a
  // constraint on it, and retry. Breadth-first, so the solution excluding the
  // fewest versions wins; the visited set keeps it deterministic and finite.
  const queue: Set<string>[] = [new Set()];
  const visited = new Set<string>(['']);
  let first: Conflict | undefined;
  for (let attempt = 0; attempt < 500 && queue.length; attempt++) {
    const excluded = queue.shift()!;
    try {
      return await resolveOnce(input, versionsOf, metaOf, excluded);
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      // Report the root cause, not whatever backtracking ran into last.
      first ??= e;
      for (const c of e.constraints) {
        if (c.from === input.consumer || excluded.has(c.from)) continue;
        const next = new Set([...excluded, c.from]);
        const key = [...next].sort().join(',');
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(next);
        }
      }
    }
  }
  if (first) throw first.toError();
  throw new ResolutionError('Dependency resolution gave up after 500 backtracking attempts.');
}

class Conflict extends Error {
  constructor(
    readonly pkg: string,
    readonly constraints: Constraint[],
    readonly available: string[],
  ) {
    super(`conflict on ${pkg}`);
  }

  toError(): ResolutionError {
    return new ResolutionError(
      `Cannot find a version of "${this.pkg}" that satisfies every constraint:\n` +
        this.constraints.map((c) => `    ${c.from} requires ${this.pkg}@${c.range}`).join('\n') +
        `\n  Available: ${this.available.join(', ')}`,
      'Align the requested ranges, or release a version compatible with all dependents.',
    );
  }
}

async function resolveOnce(
  input: ResolveInput,
  versionsOf: (n: string) => Promise<string[]>,
  metaOf: (n: string, v: string) => Promise<ArtifactMetadata>,
  excluded: Set<string>,
): Promise<ResolvedPackage[]> {
  let selected = new Map<string, string>();
  for (let iteration = 0; iteration < 100; iteration++) {
    const constraints = new Map<string, Constraint[]>();
    const add = (n: string, c: Constraint) => {
      if (!constraints.has(n)) constraints.set(n, []);
      constraints.get(n)!.push(c);
    };
    for (const [n, r] of Object.entries(input.requests)) add(n, { range: r, from: input.consumer });

    // Walk from the roots so dropped packages don't keep contributing constraints.
    const reachable = new Set(Object.keys(input.requests));
    const queue = [...reachable].sort();
    while (queue.length) {
      const n = queue.shift()!;
      const v = selected.get(n);
      if (!v) continue;
      const meta = await metaOf(n, v);
      for (const [d, r] of Object.entries(meta.dependencies)) {
        add(d, { range: r, from: `${n}@${v}` });
        if (!reachable.has(d)) {
          reachable.add(d);
          queue.push(d);
        }
      }
    }

    const next = new Map<string, string>();
    for (const n of [...constraints.keys()].sort()) {
      const cs = constraints.get(n)!;
      const available = await versionsOf(n);
      if (!available.length) {
        throw new ResolutionError(
          `No released versions of "${n}" (required by ${cs.map((c) => c.from).join(', ')})`,
          `Release it first: piper release ${n}`,
        );
      }
      const candidates = available.filter((v) => !excluded.has(`${n}@${v}`) && cs.every((c) => semver.satisfies(v, c.range)));
      if (!candidates.length) throw new Conflict(n, cs, available);
      const locked = input.locked?.[n];
      next.set(n, locked && candidates.includes(locked) ? locked : candidates[candidates.length - 1]!);
    }

    if (sameMap(next, selected)) {
      const out: ResolvedPackage[] = [];
      for (const n of [...next.keys()].sort()) {
        const v = next.get(n)!;
        out.push({ name: n, version: v, metadata: await metaOf(n, v), direct: n in input.requests, constraints: constraints.get(n)! });
      }
      return out;
    }
    selected = next;
  }
  throw new ResolutionError('Dependency resolution did not converge after 100 iterations (oscillating constraints).');
}

function sameMap(a: Map<string, string>, b: Map<string, string>) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
