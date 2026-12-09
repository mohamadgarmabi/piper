import { breakingPolicyFor } from './config.js';
import { PolicyError } from './errors.js';
import * as semver from './semver.js';
import type { PiperConfig } from './types.js';

export interface PolicyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

/** Evaluate whether releasing `to` after `from` (latest prior version) is allowed. */
export function evaluateRelease(config: PiperConfig, pkg: string, from: string | null, to: string): PolicyDecision {
  if (!from || !semver.isBreaking(from, to)) return { allowed: true, requiresApproval: false };
  const policy = breakingPolicyFor(config, pkg);
  const reason = `${pkg} ${from} -> ${to} is a breaking release`;
  if (policy === 'deny') return { allowed: false, requiresApproval: false, reason: `${reason} and policies.breakingChanges is "deny"` };
  if (policy === 'require-approval') return { allowed: true, requiresApproval: true, reason };
  return { allowed: true, requiresApproval: false };
}

export function enforce(decision: PolicyDecision, approved: boolean, approveFlag = '--approve'): void {
  if (!decision.allowed) throw new PolicyError(decision.reason!, 'Change policies.breakingChanges in piper.json, or add a per-project override.');
  if (decision.requiresApproval && !approved) {
    throw new PolicyError(`${decision.reason} and requires approval`, `Re-run with ${approveFlag} once the change has been approved.`);
  }
}

export interface CompatibilityReport {
  from: string;
  to: string;
  change: ReturnType<typeof semver.diff>;
  breaking: boolean;
  downgrade: boolean;
}

/** Compatibility of a consumer upgrade from one version to another. */
export function checkUpgrade(from: string, to: string): CompatibilityReport {
  return {
    from,
    to,
    change: semver.diff(from, to),
    breaking: semver.isBreaking(from, to),
    downgrade: semver.compare(to, from) < 0,
  };
}
