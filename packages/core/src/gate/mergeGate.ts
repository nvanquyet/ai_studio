import { matchesAny } from '../glob.js';
import { classifyChange, type ApprovalLevel, type ApprovalRules, type Severity } from '../classifier.js';

/** A change touching any of these is never merged, whatever the level: secrets and keys must not enter the repo. */
export const FORBIDDEN_PATHS = ['**/.env', '**/.env.*', '**/*.key', '**/*.pem', '**/id_rsa*', '**/*.pfx', '**/secrets/**', '**/master.key'] as const;

export type QaStatus = 'pass' | 'fail' | 'unknown';
export type ReviewStatus = 'approved' | 'pending' | 'changes_requested' | 'not_required';

export interface GateInput {
  rules: ApprovalRules;
  /** Everything the task changed relative to the base branch (committed, modified and untracked). */
  changedPaths: readonly string[];
  labels: readonly string[];
  budgetRatio?: number;
  securitySeverity?: Severity;
  /** Number of possible secrets the scan found in the change. Any secret blocks the merge, at every level. */
  secretFindings?: number;
  qa: QaStatus;
  crossReview: ReviewStatus;
  /** True once the CTO has approved this exact change on the dashboard. */
  ctoApproved?: boolean;
}

export type GateAction = 'merge' | 'wait_cto' | 'blocked';

export interface GateDecision {
  action: GateAction;
  level: ApprovalLevel;
  /** Why the change is at this level (from the classifier). */
  reasons: string[];
  /** What still stands in the way. Empty when action is "merge". */
  blockers: string[];
}

/**
 * The real gate of the company: nothing reaches the main branch unless this says "merge".
 * Pure. Order matters: failing checks block first, then the level decides who must still sign off.
 *  - QA must pass for every level (L0 included).
 *  - L1 needs the cross-department review approved; L0 needs none; L2 needs it too.
 *  - L2 additionally needs the CTO. Without that approval the answer is "wait_cto", never "merge".
 */
export function decideMerge(input: GateInput): GateDecision {
  const cls = classifyChange(input.rules, {
    changedPaths: input.changedPaths,
    labels: input.labels,
    budgetRatio: input.budgetRatio,
    securitySeverity: input.securitySeverity,
  });
  const blockers: string[] = [];

  if (input.changedPaths.length === 0) blockers.push('nothing to merge: no changed files');
  if ((input.secretFindings ?? 0) > 0) blockers.push(`${input.secretFindings} possible secret(s) found in the change: remove and rotate them`);
  for (const p of input.changedPaths) if (matchesAny(p, FORBIDDEN_PATHS)) blockers.push(`forbidden file in change: ${p}`);
  if (input.qa === 'fail') blockers.push('QA failed');
  else if (input.qa === 'unknown') blockers.push('QA has not run');

  const needsReview = cls.level !== 'L0';
  if (needsReview) {
    if (input.crossReview === 'pending') blockers.push('cross-department review is pending');
    else if (input.crossReview === 'changes_requested') blockers.push('cross-department review requested changes');
    else if (input.crossReview === 'not_required') blockers.push('cross-department review is required for ' + cls.level);
  }

  if (blockers.length > 0) return { action: 'blocked', level: cls.level, reasons: cls.reasons, blockers };
  if (cls.level === 'L2' && !input.ctoApproved) {
    return { action: 'wait_cto', level: 'L2', reasons: cls.reasons, blockers: ['waiting for CTO approval'] };
  }
  return { action: 'merge', level: cls.level, reasons: cls.reasons, blockers: [] };
}
