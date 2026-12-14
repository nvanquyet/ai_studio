import { describe, expect, it } from 'vitest';
import { issueGateState } from '../src/index.js';

const pol = (...t: string[]) => ({ stages: t.map((type) => ({ type })) });

describe('issueGateState', () => {
  it('no policy: no review needed, nothing to approve', () => {
    expect(issueGateState({ status: 'done' })).toEqual({ crossReview: 'not_required', ctoApproved: false, hasCtoStage: false, finished: true });
  });
  it('review stage pending while in_review', () => {
    const s = issueGateState({ status: 'in_review', executionPolicy: pol('review'), executionState: { status: 'pending', currentStageType: 'review' } });
    expect(s).toMatchObject({ crossReview: 'pending', finished: false, ctoApproved: false });
  });
  it('review approved and issue done', () => {
    const s = issueGateState({ status: 'done', executionPolicy: pol('review'), executionState: { status: 'completed', lastDecisionOutcome: 'approved' } });
    expect(s).toMatchObject({ crossReview: 'approved', finished: true, ctoApproved: false });
  });
  it('while the CTO stage is current the review is already approved but the CTO is not', () => {
    const s = issueGateState({ status: 'in_review', executionPolicy: pol('review', 'approval'), executionState: { status: 'pending', currentStageType: 'approval' } });
    expect(s).toMatchObject({ crossReview: 'approved', ctoApproved: false, hasCtoStage: true, finished: false });
  });
  it('both stages done means the CTO approved', () => {
    const s = issueGateState({ status: 'done', executionPolicy: pol('review', 'approval'), executionState: { status: 'completed', lastDecisionOutcome: 'approved' } });
    expect(s).toMatchObject({ crossReview: 'approved', ctoApproved: true, finished: true });
  });
  it('changes requested sends the work back', () => {
    const s = issueGateState({ status: 'in_progress', executionPolicy: pol('review'), executionState: { status: 'changes_requested', lastDecisionOutcome: 'changes_requested' } });
    expect(s.crossReview).toBe('changes_requested');
  });
  it('a done issue whose state is not completed is not trusted as finished', () => {
    const s = issueGateState({ status: 'done', executionPolicy: pol('review'), executionState: { status: 'pending', currentStageType: 'review' } });
    expect(s).toMatchObject({ finished: false, crossReview: 'pending' });
  });
  it('an unfinished issue with no policy is not finished', () => {
    expect(issueGateState({ status: 'in_progress' }).finished).toBe(false);
  });
});
