# Listing @piper/nx in the Nx plugin registry

Community plugins appear on nx.dev and in `nx list` once a PR to [nrwl/nx](https://github.com/nrwl/nx) adds them to `astro-docs/src/content/approved-community-plugins.json`.

## Requirements

| Requirement | Status |
| --- | --- |
| Automated e2e tests in the repository | Done: `packages/cli/test/e2e.test.ts` (real `piper` binary + real `npm install`), run in CI |
| `@nx/devkit` listed under `dependencies` of the plugin | Done |
| `repository.url` in the plugin's `package.json` | Done |
| Public GitHub repository | **To do**: Settings → Danger Zone → Change visibility |
| Plugin published to npm | **To do**: own the `@piper` scope on npm, then publish all five packages |

## Publishing

```sh
npm login
npm test
for p in core adapter-npm adapter-pnpm nx cli; do (cd packages/$p && npm publish); done
```

Publish in that order: each package depends on the ones before it.

## Registry entry

```json
{
  "name": "@piper/nx",
  "url": "https://github.com/mohamadgarmabi/piper",
  "description": "Independent package versions and dependency isolation for Nx monorepos: immutable artifacts, per-application snapshots and rollback."
}
```

Commit message for the nrwl/nx PR: `chore(core): nx plugin submission @piper/nx`
