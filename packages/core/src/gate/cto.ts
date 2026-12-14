import { createHash } from 'node:crypto';

/**
 * CTO approval card for an L2 change. The card is bound to a digest of the exact change, so approving version 1 of a change
 * never lets version 2 (different files or different content) through: after any edit the old approval no longer matches.
 */
export function changeDigest(paths: readonly string[], trackedDiff: string, untracked: readonly { path: string; content: string }[]): string {
  const h = createHash('sha256');
  h.update([...paths].sort().join('\n')); h.update('\0'); h.update(trackedDiff); h.update('\0');
  for (const u of [...untracked].sort((a, b) => (a.path < b.path ? -1 : 1))) { h.update(u.path); h.update('\0'); h.update(u.content); h.update('\0'); }
  return h.digest('hex');
}

export interface CtoRequestInput {
  issueId: string;
  issueIdentifier: string;
  title: string;
  level: 'L2';
  reasons: readonly string[];
  changedPaths: readonly string[];
  digest: string;
  qa: string;
  crossReview: string;
}

export interface CtoRequestPayload extends Record<string, unknown> {
  kind: 'studio-l2-merge';
  issueId: string;
  issueIdentifier: string;
  changeDigest: string;
  title: string;
  summary: string;
  reasons: string[];
  changedPaths: string[];
  checks: { qa: string; crossReview: string };
}

export function buildCtoRequest(i: CtoRequestInput): CtoRequestPayload {
  const shown = i.changedPaths.slice(0, 20);
  const more = i.changedPaths.length - shown.length;
  return {
    kind: 'studio-l2-merge',
    issueId: i.issueId,
    issueIdentifier: i.issueIdentifier,
    changeDigest: i.digest,
    title: `Approve merge: ${i.issueIdentifier} ${i.title}`,
    summary: [
      `${i.issueIdentifier} is ready to merge but touches CTO-controlled areas.`,
      `Why L2: ${i.reasons.join('; ') || 'n/a'}.`,
      `Checks so far: QA ${i.qa}, cross-review ${i.crossReview}.`,
      `Files (${i.changedPaths.length}): ${shown.join(', ')}${more > 0 ? `, +${more} more` : ''}.`,
      'Approve to allow the merge gate to merge this exact change. Reject to send it back.',
    ].join('\n'),
    reasons: [...i.reasons],
    changedPaths: [...i.changedPaths],
    checks: { qa: i.qa, crossReview: i.crossReview },
  };
}

export interface ApprovalView { id: string; status: string; payload?: Record<string, unknown> | null }
export type CtoState = { state: 'none' } | { state: 'pending' | 'approved' | 'rejected' | 'revision_requested'; id: string };

/**
 * Find the card that answers this exact change. Approved wins over everything older; a card for a different digest is ignored
 * (the change moved on). Pure.
 */
export function ctoStateFor(approvals: readonly ApprovalView[], issueId: string, digest: string): CtoState {
  const mine = approvals.filter((a) => a.payload?.kind === 'studio-l2-merge' && a.payload.issueId === issueId && a.payload.changeDigest === digest);
  if (mine.length === 0) return { state: 'none' };
  const pick = (s: string) => mine.find((a) => a.status === s);
  const a = pick('approved') ?? pick('pending') ?? pick('revision_requested') ?? pick('rejected');
  if (!a) return { state: 'none' }; // cancelled only
  return { state: a.status as 'pending' | 'approved' | 'rejected' | 'revision_requested', id: a.id };
}
