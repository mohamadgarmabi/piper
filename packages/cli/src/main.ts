import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { NpmAdapter } from '@piper-dev/adapter-npm';
import { PnpmAdapter } from '@piper-dev/adapter-pnpm';
import {
  CONFIG_FILE,
  ExitCode,
  exists,
  findWorkspaceRoot,
  initialConfig,
  loadConfig,
  Piper,
  PiperError,
  stableStringify,
  type BumpType,
  type ExecutionPlan,
  type PackageManagerAdapter,
  type PiperConfig,
} from '@piper-dev/core';
import { renderDiff, renderGraph, renderPlan, renderStatus } from './render.js';

export const USAGE = `piper — independent versions and dependency isolation for monorepos

Usage: piper <command> [options]

Commands:
  init                                  Create piper.json in this workspace
  graph                                 Packages, versions and which applications use them
  status [--affected --base=<ref>]      Version status, outdated packages and isolation checks
  release <pkg> [--bump=<type>|--version=<v>] [--preid=<id>] [--approve]
                                        Pack <pkg> into the immutable store as a new version
  install <pkg>[@<version|range>] --project=<app>
                                        Add or pin a package version in one application
  upgrade <pkg> --project=<app> [--to=<version|range>] [--allow-breaking]
                                        Move one application to a newer version of <pkg>
  snapshot [--project=<app>]            Create or refresh dependency snapshots
  rollback --project=<app> [--to=<revision>]
                                        Restore a previous snapshot revision
  diff <app> [<other-app>] [--from=<rev>] [--to=<rev>]
                                        Compare snapshots
  promote <pkg>@<version> --to=<channel>
                                        Promote a released version to a release channel

Global options:
  --dry-run        Show the execution plan without changing files
  --json           Machine-readable output
  --cwd=<dir>      Workspace directory (default: current directory)
  --no-nx          Ignore Nx even if nx.json exists (use piper.json globs)
  -h, --help       Show this help

Exit codes: 0 ok, 1 error, 2 usage, 3 policy, 4 integrity, 5 resolution, 6 config`;

const OPTIONS = {
  project: { type: 'string', short: 'p' },
  bump: { type: 'string' },
  version: { type: 'string' },
  preid: { type: 'string' },
  approve: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  json: { type: 'boolean' },
  cwd: { type: 'string' },
  to: { type: 'string' },
  from: { type: 'string' },
  'allow-breaking': { type: 'boolean' },
  affected: { type: 'boolean' },
  base: { type: 'string' },
  head: { type: 'string' },
  'no-nx': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

const BUMPS: BumpType[] = ['major', 'minor', 'patch', 'premajor', 'preminor', 'prepatch', 'prerelease'];

export interface Io {
  out(s: string): void;
  err(s: string): void;
}

const stdio: Io = {
  out: (s) => process.stdout.write(s.endsWith('\n') ? s : `${s}\n`),
  err: (s) => process.stderr.write(s.endsWith('\n') ? s : `${s}\n`),
};

class UsageError extends PiperError {
  constructor(message: string) {
    super(message, ExitCode.Usage, 'Run `piper --help` for usage.');
  }
}

async function selectAdapter(root: string, config: PiperConfig): Promise<PackageManagerAdapter> {
  if (config.packageManager === 'pnpm') return new PnpmAdapter();
  if (config.packageManager === 'npm') return new NpmAdapter();
  const pnpm = new PnpmAdapter();
  return (await pnpm.detect(root)) ? pnpm : new NpmAdapter();
}

async function createEngine(root: string, useNx: boolean, io: Io, quiet: boolean): Promise<Piper> {
  if (useNx && (await exists(path.join(root, 'nx.json')))) {
    try {
      const nx = (await import('@piper-dev/nx')) as typeof import('@piper-dev/nx');
      return await nx.createPiper(root);
    } catch (e) {
      if (!quiet) io.err(`warning: could not use the Nx project graph (${(e as Error).message}); falling back to piper.json globs`);
    }
  }
  const config = await loadConfig(root);
  return new Piper({ workspaceRoot: root, config, adapter: await selectAdapter(root, config) });
}

const req = (v: string | undefined, what: string): string => {
  if (!v) throw new UsageError(`Missing ${what}`);
  return v;
};

const int = (v: string | undefined, flag: string): number | undefined => {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new UsageError(`${flag} must be a revision number`);
  return Number(v);
};

export async function main(argv: string[], io: Io = stdio): Promise<number> {
  let json = argv.includes('--json');
  try {
    const { values: o, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    json = !!o.json;
    const [command, ...args] = positionals;
    if (o.help || !command) {
      io.out(USAGE);
      return command || o.help ? ExitCode.Ok : ExitCode.Usage;
    }
    const root = await findWorkspaceRoot(o.cwd ?? process.cwd());
    const dryRun = !!o['dry-run'];
    const emit = (value: unknown, human: string) => io.out(json ? JSON.stringify(value, null, 2) : human);
    const emitPlan = (plan: ExecutionPlan) => emit(plan, renderPlan(plan));

    if (command === 'init') {
      const file = path.join(root, CONFIG_FILE);
      if (await exists(file)) {
        emit({ created: false, file }, `${CONFIG_FILE} already exists`);
        return ExitCode.Ok;
      }
      const hasNx = await exists(path.join(root, 'nx.json'));
      const packages = [(await exists(path.join(root, 'packages'))) && 'packages/*', (await exists(path.join(root, 'libs'))) && 'libs/*'].filter(
        (x): x is string => !!x,
      );
      const config = initialConfig({ packages: packages.length ? packages : undefined });
      if (!dryRun) await fs.writeFile(file, stableStringify(config));
      const hint = hasNx ? '\nNx detected: run `nx g @piper-dev/nx:init` to also register the Nx plugin.' : '';
      emit({ created: !dryRun, file, config }, `${dryRun ? '[dry-run] would create' : 'Created'} ${CONFIG_FILE}${hint}`);
      return ExitCode.Ok;
    }

    const piper = await createEngine(root, !o['no-nx'], io, json);

    switch (command) {
      case 'graph': {
        const status = await piper.status();
        const graph = await piper.graph();
        const value = {
          provider: piper.provider.name,
          packages: status.packages.map((p) => ({ ...p, dependsOn: graph.internalDepsOf(p.name) })),
          consumers: status.consumers.map((c) => ({ consumer: c.consumer, mode: c.mode, packages: Object.fromEntries(c.packages.map((p) => [p.name, p.version])) })),
        };
        emit(value, renderGraph(value));
        return ExitCode.Ok;
      }
      case 'status': {
        const status = await piper.status();
        let affected: string[] | undefined;
        if (o.affected) {
          const nx = (await import('@piper-dev/nx')) as typeof import('@piper-dev/nx');
          affected = await nx.affectedPackages(piper, req(o.base, '--base=<git ref> for --affected'), o.head);
        }
        emit({ ...status, affected }, renderStatus(status, affected));
        return status.consumers.some((c) => c.packages.some((p) => !p.integrityOk)) ? ExitCode.IntegrityFailure : ExitCode.Ok;
      }
      case 'release': {
        const name = req(args[0], 'package name: piper release <pkg>');
        if (o.bump && !BUMPS.includes(o.bump as BumpType)) throw new UsageError(`--bump must be one of ${BUMPS.join(', ')}`);
        emitPlan(await piper.release(name, { bump: o.bump as BumpType | undefined, version: o.version, preid: o.preid, approve: o.approve, dryRun }));
        return ExitCode.Ok;
      }
      case 'install': {
        const spec = req(args[0], 'package: piper install <pkg>[@version] --project=<app>');
        emitPlan(await piper.install(req(o.project, '--project=<app>'), spec, { dryRun }));
        return ExitCode.Ok;
      }
      case 'upgrade': {
        const name = req(args[0], 'package: piper upgrade <pkg> --project=<app>');
        emitPlan(await piper.upgrade(req(o.project, '--project=<app>'), name, { to: o.to, allowBreaking: o['allow-breaking'], dryRun }));
        return ExitCode.Ok;
      }
      case 'snapshot': {
        emitPlan(await piper.snapshot(o.project, { dryRun }));
        return ExitCode.Ok;
      }
      case 'rollback': {
        emitPlan(await piper.rollback(req(o.project, '--project=<app>'), { to: int(o.to, '--to'), dryRun }));
        return ExitCode.Ok;
      }
      case 'diff': {
        const a = req(args[0], 'application: piper diff <app> [<other-app>]');
        const changes = await piper.diff(a, args[1], int(o.from, '--from'), int(o.to, '--to'));
        emit({ changes }, renderDiff(changes));
        return ExitCode.Ok;
      }
      case 'promote': {
        emitPlan(await piper.promote(req(args[0], '<pkg>@<version>'), req(o.to, '--to=<channel>'), { dryRun }));
        return ExitCode.Ok;
      }
      default:
        throw new UsageError(`Unknown command "${command}"`);
    }
  } catch (e) {
    const err = e as Error;
    const code = e instanceof PiperError ? e.code : (err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? ExitCode.Usage : ExitCode.Error;
    const hint = e instanceof PiperError ? e.hint : undefined;
    if (json) io.out(JSON.stringify({ error: { message: err.message, code, hint } }, null, 2));
    else io.err(`error: ${err.message}${hint ? `\nhint: ${hint}` : ''}`);
    return code;
  }
}
