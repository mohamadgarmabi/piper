# Dependency modes

Each consumer has a `dependencyMode` (default from `consumers.dependencyMode`, overridable per project in `projects`).

## `snapshot` (recommended default)

The consumer's `package.json` points every package in its snapshot closure at an immutable tarball in the store:

```json
"dependencies": {
  "ui": "file:../../.piper/store/ui/2.4.0/ui-2.4.0.tgz",
  "utils": "file:../../.piper/store/utils/1.1.0/utils-1.1.0.tgz"
}
```

npm and pnpm extract `file:` tarballs as real directories (not symlinks) and record the tarball's `sha512` integrity in the lockfile — the same value Piper records in the snapshot, so `piper status` can check them against each other.

**Limitations**

- **Transitive packages are flattened.** Artifacts hide internal dependencies from the package manager (`piper.dependencies`), so the consumer lists the whole closure directly. One version of each package per consumer.
- **Hoisting.** In npm workspaces the hoisted `node_modules/<pkg>` may still be the workspace symlink; the consumer's own `node_modules/<pkg>` (the tarball) wins for code inside that consumer. `piper status` reports any consumer that would still resolve a package through a workspace symlink.
- **TypeScript path aliases** (typical in Nx's `tsconfig.base.json`) make the compiler and bundlers read package *source*, bypassing the snapshot. `piper status` reports every alias that affects a snapshot consumer; override `paths` in that application's tsconfig.
- **Bundler aliases** (webpack/vite `resolve.alias`) are not detected yet.
- The store is meant to be committed (or, in a later milestone, synced to remote storage). If `.piper/store` is git-ignored, snapshots are not reproducible on other machines.
- pnpm lockfile verification is a text check (no YAML parser), not a full parse.

## `registry`

The consumer's manifest gets exact versions (`"ui": "2.4.0"`). Use this once packages are published to a registry. Publishing itself is not implemented in this milestone, so Piper only manages the manifest; the registry must already contain the version.

## `linked`

Traditional workspace dependency (`workspace:*`). Piper does not manage the consumer at all: `snapshot` skips it, `install`/`upgrade` refuse with a hint. Useful for local development of a package together with one app, or for apps not yet migrated.
