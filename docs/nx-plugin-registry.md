# Listing @piper-dev/nx in the Nx plugin registry

Community plugins appear on nx.dev and in `nx list` once a PR to [nrwl/nx](https://github.com/nrwl/nx) adds them to `astro-docs/src/content/approved-community-plugins.json`.

## Requirements

| Requirement | Status |
| --- | --- |
| Automated e2e tests in the repository | Done: `packages/cli/test/e2e.test.ts` (real `piper` binary + real `npm install`), run in CI |
| `@nx/devkit` listed under `dependencies` of the plugin | Done |
| `repository.url` in the plugin's `package.json` | Done |
| Public GitHub repository | **To do**: Settings → Danger Zone → Change visibility |
| Plugin published to npm | **To do**: create the free npm organization `piper-dev`, then publish all five packages |

## Publishing

1. Create the free npm organization **piper-dev**: npmjs.com → profile menu → Add Organization → name `piper-dev`, plan "Unlimited public packages" (free).
2. Create an npm access token with publish rights to `@piper-dev` (Access Tokens → Generate New Token → Granular, packages and scopes: read and write, organization `piper-dev`).
3. Add it to this repository as the secret `NPM_TOKEN` (Settings → Secrets and variables → Actions).
4. Create a GitHub release (e.g. tag `v0.1.0`). The **Publish to npm** workflow tests and publishes every package whose version isn't on npm yet, in dependency order, with provenance.

## Registry entry

```json
{
  "name": "@piper-dev/nx",
  "url": "https://github.com/mohamadgarmabi/piper",
  "description": "Independent package versions and dependency isolation for Nx monorepos: immutable artifacts, per-application snapshots and rollback."
}
```

Commit message for the nrwl/nx PR: `chore(core): nx plugin submission @piper-dev/nx`
