import type { ExecutionPlan, SnapshotChange, StatusResult } from '@piper-dev/core';

export function renderPlan(plan: ExecutionPlan): string {
  const lines = [`${plan.dryRun ? '[dry-run] ' : ''}piper ${plan.command}`];
  if (!plan.steps.length) lines.push('  nothing to do');
  for (const s of plan.steps) lines.push(`  ${s.action.padEnd(9)} ${s.target}${s.detail ? `  ${s.detail}` : ''}`);
  for (const w of plan.warnings) lines.push(`  ! ${w}`);
  if (plan.dryRun) lines.push('  (no files were changed)');
  return lines.join('\n');
}

export function renderGraph(g: {
  provider: string;
  packages: { name: string; versions: string[]; dependsOn: string[]; usedBy: Record<string, string> }[];
  consumers: { consumer: string; mode: string; packages: Record<string, string> }[];
}): string {
  const lines = [`Packages (source: ${g.provider})`];
  for (const p of g.packages) {
    lines.push(`  ${p.name}  [${p.versions.join(', ') || 'unreleased'}]${p.dependsOn.length ? `  depends on: ${p.dependsOn.join(', ')}` : ''}`);
  }
  lines.push('', 'Applications');
  for (const c of g.consumers) {
    const deps = Object.entries(c.packages).map(([n, v]) => `${n}@${v}`);
    lines.push(`  ${c.consumer} (${c.mode})  ${deps.join('  ') || '(no snapshot)'}`);
  }
  return lines.join('\n');
}

export function renderStatus(s: StatusResult, affected?: string[]): string {
  const lines: string[] = [];
  for (const c of s.consumers) {
    lines.push(`${c.consumer}  mode=${c.mode}  revision=${c.revision ?? '-'}`);
    for (const p of c.packages) {
      const flag = !p.integrityOk ? '  INTEGRITY FAILED' : p.outdated ? `  (latest ${p.latest})` : '';
      lines.push(`  ${p.direct ? '' : '~ '}${p.name}@${p.version}${flag}`);
    }
    for (const i of c.issues) lines.push(`  ! ${i}`);
  }
  if (affected) lines.push('', `Affected packages: ${affected.join(', ') || '(none)'}`);
  return lines.join('\n') || 'No applications found.';
}

export function renderDiff(changes: SnapshotChange[]): string {
  if (!changes.length) return 'No differences.';
  return changes
    .map((c) => (c.kind === 'changed' ? `~ ${c.name}  ${c.from} -> ${c.to}` : c.kind === 'added' ? `+ ${c.name}@${c.to}` : `- ${c.name}@${c.from}`))
    .join('\n');
}
