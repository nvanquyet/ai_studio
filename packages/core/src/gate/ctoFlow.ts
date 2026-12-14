import { asList, type PaperclipApi } from '../paperclip/client.js';
import { buildCtoRequest, ctoStateFor, type ApprovalView, type CtoRequestInput, type CtoState } from './cto.js';

export interface CtoStepInput extends Omit<CtoRequestInput, 'level'> {
  companyId: string;
}

export type CtoStepResult =
  | { step: 'approved'; approvalId: string }
  | { step: 'waiting'; approvalId: string }
  | { step: 'rejected'; approvalId: string; reason: 'rejected' | 'revision_requested' }
  | { step: 'requested'; approvalId: string; cancelledStale: string[] };

/**
 * Advance the CTO card for one L2 change. Reads the cards of the company, decides what the current state of THIS change is
 * (cards for an older digest are ignored) and acts:
 *  - approved   -> nothing to do, the gate may merge
 *  - pending    -> keep waiting
 *  - rejected / revision requested -> stop; the worker must change the work (a new digest then gets a new card)
 *  - none       -> create a card (type request_board_approval, payload bound to the digest) and cancel older pending cards
 *                  of the same issue, so the CTO never sees a card for a version that no longer exists.
 * With dryRun nothing is written: a missing card is reported as `requested` with approvalId "(dry-run)".
 */
export async function advanceCtoCard(api: PaperclipApi, input: CtoStepInput, opts: { dryRun?: boolean } = {}): Promise<CtoStepResult> {
  const approvals = asList<ApprovalView>(await api.request('GET', `/companies/${input.companyId}/approvals`), 'approvals');
  const state: CtoState = ctoStateFor(approvals, input.issueId, input.digest);
  if (state.state === 'approved') return { step: 'approved', approvalId: state.id };
  if (state.state === 'pending') return { step: 'waiting', approvalId: state.id };
  if (state.state === 'rejected' || state.state === 'revision_requested') return { step: 'rejected', approvalId: state.id, reason: state.state };

  const stale = approvals.filter((a) => a.status === 'pending' && a.payload?.kind === 'studio-l2-merge' && a.payload.issueId === input.issueId && a.payload.changeDigest !== input.digest);
  if (opts.dryRun) return { step: 'requested', approvalId: '(dry-run)', cancelledStale: stale.map((a) => a.id) };

  const cancelled: string[] = [];
  for (const a of stale) {
    await api.request('POST', `/approvals/${a.id}/cancel`, { reason: 'The change was edited after this card was created; a new card replaces it.' });
    cancelled.push(a.id);
  }
  const payload = buildCtoRequest({ ...input, level: 'L2' });
  const created = await api.request<{ id: string }>('POST', `/companies/${input.companyId}/approvals`, {
    type: 'request_board_approval',
    payload,
    issueIds: [input.issueId],
  });
  return { step: 'requested', approvalId: created.id, cancelledStale: cancelled };
}
