import { z } from 'zod';
import { matchesAny } from './glob.js';

export const SEVERITIES = ['none', 'low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** approval-rules.yaml */
export const approvalRulesSchema = z.object({
  version: z.literal(1),
  l2: z.object({
    /** Any changed path matching one of these globs needs the CTO. */
    paths: z.array(z.string()).default([]),
    /** Any of these labels on the task needs the CTO. */
    labels: z.array(z.string()).default([]),
    /** Spent / monthly budget at or above this ratio (0-1) needs the CTO. */
    budgetRatio: z.number().min(0).max(1).default(0.8),
    /** A security finding at or above this severity needs the CTO. */
    securityAtLeast: z.enum(SEVERITIES).default('high'),
  }),
  l0: z.object({
    /** A task with one of these labels may be L0... */
    labels: z.array(z.string()).default([]),
    /** ...but only if every changed path matches one of these globs (empty = no path restriction). */
    paths: z.array(z.string()).default([]),
  }),
});
export type ApprovalRules = z.infer<typeof approvalRulesSchema>;

export type ApprovalLevel = 'L0' | 'L1' | 'L2';

export interface ChangeSummary {
  /** Paths changed by the task, relative to the project repo root. */
  changedPaths: readonly string[];
  labels: readonly string[];
  /** Spent / monthly budget for the department that owns the task. 0 when no budget is set. */
  budgetRatio?: number;
  /** Highest severity reported by the Security check for this change. */
  securitySeverity?: Severity;
}

export interface Classification {
  level: ApprovalLevel;
  /** Human-readable reasons, in the order the rules fired. Empty for plain L1. */
  reasons: string[];
}

const severityRank = (s: Severity): number => SEVERITIES.indexOf(s);

/**
 * Decide the approval level of a change. Pure and deterministic: no I/O, no clock.
 * L2 wins over everything; L0 needs an explicit allow-listed label AND (if configured) only allow-listed paths.
 */
export function classifyChange(rules: ApprovalRules, change: ChangeSummary): Classification {
  const reasons: string[] = [];

  for (const p of change.changedPaths) {
    if (matchesAny(p, rules.l2.paths)) reasons.push(`path "${p}" is under CTO-controlled paths`);
  }
  const l2Labels = new Set(rules.l2.labels.map((l) => l.toLowerCase()));
  for (const label of change.labels) {
    if (l2Labels.has(label.toLowerCase())) reasons.push(`label "${label}" requires CTO approval`);
  }
  if ((change.budgetRatio ?? 0) >= rules.l2.budgetRatio && rules.l2.budgetRatio > 0) {
    reasons.push(`budget at ${Math.round((change.budgetRatio ?? 0) * 100)}% (limit ${Math.round(rules.l2.budgetRatio * 100)}%)`);
  }
  const sev = change.securitySeverity ?? 'none';
  if (sev !== 'none' && severityRank(sev) >= severityRank(rules.l2.securityAtLeast)) {
    reasons.push(`security finding of severity "${sev}"`);
  }
  if (reasons.length > 0) return { level: 'L2', reasons };

  const l0Labels = new Set(rules.l0.labels.map((l) => l.toLowerCase()));
  const hasL0Label = change.labels.some((l) => l0Labels.has(l.toLowerCase()));
  if (hasL0Label) {
    const pathsOk =
      rules.l0.paths.length === 0 || change.changedPaths.every((p) => matchesAny(p, rules.l0.paths));
    if (pathsOk) return { level: 'L0', reasons: [] };
  }
  return { level: 'L1', reasons: [] };
}
