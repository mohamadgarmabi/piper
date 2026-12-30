# Piper

[![Docs](https://img.shields.io/badge/docs-mohamadgarmabi.github.io%2Fpiper-0f766e)](https://mohamadgarmabi.github.io/piper/)
[![CI](https://github.com/mohamadgarmabi/piper/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamadgarmabi/piper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Independent version management and dependency isolation for monorepos.

📖 **Documentation: [mohamadgarmabi.github.io/piper](https://mohamadgarmabi.github.io/piper/)** — what Piper fixes, quick start, commands and configuration.

Applications in a monorepo usually consume their sibling packages through workspace links, so every change to `packages/ui` immediately flows into every app. Piper changes that: packages are released as **immutable, content-addressed artifacts**, and each application consumes **explicitly selected versions** recorded in its own **dependency snapshot**.

```
packages/ui   releases: 2.3.1  2.4.0  3.0.0

apps/app-a  -> ui@2.4.0
apps/app-b  -> ui@2.3.1
apps/app-c  -> ui@2.3.1
```

Publishing `ui@3.0.0` changes nothing for any app until that app upgrades on purpose — and it can roll back.

## Principles

- Nx is the orchestration layer, not the version engine. `@piper-dev/core` has no Nx (or Turborepo) dependency.
- Releasing a package never upgrades its consumers.
- Artifacts are immutable and reproducible: the same source always packs to the same bytes.
- Every snapshot pins exact versions and integrity hashes.
- No npm registry required: everything works from a local store in `.piper/`.

## Packages

| Package | Responsibility |
| --- | --- |
| [`@piper-dev/core`](packages/core) | SemVer engine, dependency graph, resolver, artifact store, snapshots, policies, channels |
| [`@piper-dev/nx`](packages/nx) | Nx Project Graph provider, inferred targets, `init` generator, `release`/`snapshot` executors, config JSON schema |
| [`@piper-dev/cli`](packages/cli) | The `piper` command |
| [`@piper-dev/adapter-npm`](packages/adapter-npm) | Writes snapshots into `package.json`, verifies `package-lock.json` |
| [`@piper-dev/adapter-pnpm`](packages/adapter-pnpm) | Same for pnpm / `pnpm-lock.yaml` |

## Quick start (Nx workspace)

```sh
npm install -D @piper-dev/nx @piper-dev/cli
nx g @piper-dev/nx:init          # writes piper.json, registers the plugin in nx.json

npx piper release utils      # first release uses the version in package.json
npx piper release ui
npx piper snapshot           # pin every app to what it uses today
npm install                  # apps now resolve packages from .piper/store tarballs
```

Day to day:

```sh
npx piper release ui --bump=minor            # ui@2.4.0 — no app changes
npx piper install ui@2.4.0 --project=app-a   # only app-a moves
npx piper upgrade ui --project=app-b         # to latest; majors need --allow-breaking
npx piper status                             # version matrix + integrity + isolation checks
npx piper diff app-a app-b
npx piper rollback --project=app-a           # restore the previous snapshot
npx piper promote ui@2.4.0 --to=staging
```

Through Nx, the plugin also infers targets so builds run first and Nx handles scheduling:

```sh
nx run ui:piper-release --bump=minor   # dependsOn: build
nx run app-a:piper-snapshot
```

Without Nx, the same commands work from `piper.json` globs (`packages.include`, `consumers.include`).

Every mutating command supports `--dry-run` (prints the execution plan, writes nothing) and `--json` (machine-readable output). Exit codes: `0` ok, `1` error, `2` usage, `3` policy, `4` integrity, `5` resolution, `6` config.

## Configuration

`piper.json` (validated against [`@piper-dev/nx/schema.json`](packages/nx/schema.json); every field has a default):

```json
{
  "$schema": "./node_modules/@piper-dev/nx/schema.json",
  "versioning": { "strategy": "independent", "source": "cli" },
  "packages": { "include": ["packages/*"], "exclude": ["packages/internal-*"] },
  "consumers": { "include": ["apps/*"], "dependencyMode": "snapshot" },
  "release": { "channels": ["dev", "staging", "production"], "autoPublish": false },
  "policies": { "breakingChanges": "require-approval", "updateDependents": "manual" },
  "packageManager": "auto",
  "projects": {
    "ui": { "outputPath": "dist/packages/ui" },
    "legacy-app": { "dependencyMode": "linked" }
  }
}
```

## What's on disk

```
.piper/
  store/<pkg>/<version>/<pkg>-<version>.tgz   immutable artifact
  store/<pkg>/<version>/metadata.json         integrity, internal deps, commit marker
  snapshots/<app>.json                        current snapshot
  snapshots/.history/<app>/<revision>.json    every revision (rollback source)
  channels/<channel>.json                     channel -> version pointers
```

Commit `.piper/` (except `tmp/` and `lock`) so snapshots are reproducible on every machine and in CI.

## Docs

- [Documentation site](https://mohamadgarmabi.github.io/piper/)
- [Architecture](docs/architecture.md)
- [Dependency modes and their limitations](docs/dependency-modes.md)

## Development

```sh
npm install
npm test      # builds all packages and runs node:test suites
```

## Status

This is the first milestone: the core engine (roadmap phase 1) and Nx integration + CLI (phase 2). Not yet implemented: version plans as a bump source, registry publishing, remote artifact storage, approval workflow beyond `--approve`, audit log, Turborepo/Yarn adapters.

## License

MIT
