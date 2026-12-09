# Architecture

Piper is a **core engine plus adapters**. The engine knows nothing about Nx or a particular package manager; those plug in through two interfaces defined in `@piper-dev/core/src/types.ts`.

```
            ┌──────────── @piper-dev/cli ────────────┐      ┌──── @piper-dev/nx ────┐
            │ parse args, render plans, exit codes│      │ plugin, generator, │
            └───────────────┬─────────────────────┘      │ executors          │
                            │                            └─────────┬──────────┘
                            ▼                                      ▼
   ┌──────────────────────────────── @piper-dev/core ─────────────────────────────────┐
   │ Piper (engine.ts) — every mutating method returns an ExecutionPlan           │
   │   semver · graph · dependency-resolver · artifact-store · snapshot-manager   │
   │   policy-engine · channels · isolation · config                              │
   │                                                                              │
   │   WorkspaceProvider  ◄── FileSystemWorkspaceProvider (core, globs)           │
   │                      ◄── NxWorkspaceProvider (@piper-dev/nx, Project Graph)      │
   │   PackageManagerAdapter ◄── NpmAdapter / PnpmAdapter                         │
   └──────────────────────────────────────────────────────────────────────────────┘
```

## Modules

| Module | Responsibility |
| --- | --- |
| `semver.ts` | Dependency-free SemVer 2.0.0: parse, precedence, bumps (incl. prereleases), npm-compatible ranges, breaking-change classification (0.x aware). |
| `graph.ts` | Source-level dependency graph: dependents, transitive dependents (impact analysis), topological order, cycle detection. |
| `workspace.ts` | Nx-independent discovery from `piper.json` globs. |
| `tarball.ts` | Deterministic npm-style `.tgz` (sorted entries, fixed mtime/uid/gid, header-less gzip mtime). |
| `artifact-store.ts` | Append-only local store. Content hashes (`sha512` SRI + `sha256`), immutability enforcement, integrity verification, interrupted-release recovery. |
| `dependency-resolver.ts` | Deterministic flat resolution per consumer with transitive constraints, "keep locked if still valid", and breadth-first backtracking on conflicts. |
| `snapshot-manager.ts` | Per-consumer snapshots with digest, full revision history, diffs. |
| `policy-engine.ts` | Breaking-release policy (`allow` / `require-approval` / `deny`), upgrade compatibility report. |
| `channels.ts` | `dev → staging → production` pointers; promotion copies the pointer, preserving artifact identity. |
| `isolation.ts` | Detects isolation bypasses: TypeScript `paths` aliases and `node_modules` symlinks into workspace source. |
| `engine.ts` | `Piper` facade: `release`, `install`, `upgrade`, `snapshot`, `rollback`, `status`, `diff`, `promote`. |

## Release lifecycle

1. Nx builds the package (`piper-release` target `dependsOn: build`), or `outputPath` points at the build output.
2. Version is determined (`--version`, `--bump`, or `package.json` on first release).
3. Internal dependencies are converted from the workspace protocol to concrete ranges (`workspace:*` → exact, `workspace:^` → `^x.y.z`) and must already be released.
4. Policy is evaluated against the previous lower version; breaking releases may need `--approve`.
5. The package is packed deterministically. Internal deps are moved from `dependencies` into `piper.dependencies` inside the artifact, so package managers never resolve them through the workspace.
6. Under a file lock: leftovers from interrupted releases are removed, the tarball is written exclusively (never overwritten), then `metadata.json` is written atomically as the commit marker. The version is added to the first channel.
7. Consumers using the package are listed as *not upgraded*.

## Snapshot lifecycle

`install` / `upgrade` / `snapshot` update the consumer's direct requests, resolve the closure against the store, verify every artifact's integrity, write a new snapshot revision (history first, then the current pointer, both atomic), and ask the package manager adapter to rewrite the consumer's manifest. The user (or CI) then runs `npm install` / `pnpm install`; `piper status` verifies the lockfile agrees with the snapshot.

`rollback` re-applies an older revision as a **new** revision, so history is never rewritten.

## Reliability

- Atomic writes (temp file + fsync + rename) for every JSON file.
- Exclusive creation for tarballs: an existing version can never be overwritten.
- A cross-process lock (`.piper/lock`, stale-lock detection by pid/age) serialises store and snapshot writes.
- Deterministic resolution and packing: same inputs, same snapshot digest.
