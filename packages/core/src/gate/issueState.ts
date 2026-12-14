import type { ReviewStatus } from './mergeGate.js';

/** The part of a Paperclip issue the gate reads. */
export interface IssueGateView {
  status: string;
  executionPolicy?: { stages?: { type: string }[] } | null;
  executionState?: {
    status?: string | null;
    currentStageType?: string | null;
    lastDecisionOutcome?: string | null;
  } | null;
}

export interface IssueGateState {
  crossReview: ReviewStatus;
  /** true only when the policy has a CTO approval stage and it was approved */
  ctoApproved: boolean;
  /** policy has a CTO approval stage at all */
  hasCtoStage: boolean;
  /** the worker is finished (all policy stages passed, issue done) */
  finished: boolean;
}

/**
 * Pure: read review/approval progress off a Paperclip issue.
 * Stages run in order (review, then approval), so while the approval stage is current the review is already approved.
 * An issue with no stage of a kind reports "not_required" for review and no CTO approval.
 */
export function issueGateState(issue: IssueGateView): IssueGateState {
  const stages = (issue.executionPolicy?.stages ?? []).map((s) => s.type);
  const hasReview = stages.includes('review');
  const hasCtoStage = stages.includes('approval');
  const es = issue.executionState ?? null;
  const done = issue.status === 'done';
  const completed = done && (es?.status === 'completed' || es == null);
  const current = es?.currentStageType ?? null;

  let crossReview: ReviewStatus;
  if (!hasReview) crossReview = 'not_required';
  else if (es?.lastDecisionOutcome === 'changes_requested' && !completed) crossReview = 'changes_requested';
  else if (completed || current === 'approval') crossReview = 'approved';
  else crossReview = 'pending';

  const ctoApproved = hasCtoStage && completed;
  return { crossReview, ctoApproved, hasCtoStage, finished: completed };
}
