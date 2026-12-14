import { describe, expect, it } from 'vitest';
import { advanceCtoCard, type PaperclipApi } from '../src/index.js';

type Call = { method: string; route: string; body?: unknown };
function fakeApi(approvals: unknown[]) {
  const calls: Call[] = [];
  const api: PaperclipApi = {
    async request<T>(method: string, route: string, body?: unknown) {
      calls.push({ method, route, body });
      if (method === 'GET') return approvals as T;
      if (route.endsWith('/approvals')) return { id: 'new-card' } as T;
      return {} as T;
    },
  };
  return { api, calls };
}
const input = { companyId: 'c1', issueId: 'i1', issueIdentifier: 'AIG-5', title: 'Change jump', reasons: ['label gameplay-change'], changedPaths: ['design/gdd/jump.md'], digest: 'D2', qa: 'pass', crossReview: 'approved' };
const card = (id: string, status: string, digest: string) => ({ id, status, payload: { kind: 'studio-l2-merge', issueId: 'i1', changeDigest: digest } });

describe('advanceCtoCard', () => {
  it('creates a board approval bound to the digest when there is no card', async () => {
    const { api, calls } = fakeApi([]);
    const r = await advanceCtoCard(api, input);
    expect(r).toEqual({ step: 'requested', approvalId: 'new-card', cancelledStale: [] });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.route).toBe('/companies/c1/approvals');
    expect(post.body).toMatchObject({ type: 'request_board_approval', issueIds: ['i1'], payload: { kind: 'studio-l2-merge', changeDigest: 'D2', issueIdentifier: 'AIG-5' } });
  });
  it('reports approved, pending and rejected cards of the same digest without writing', async () => {
    for (const [status, step] of [['approved', 'approved'], ['pending', 'waiting'], ['rejected', 'rejected'], ['revision_requested', 'rejected']] as const) {
      const { api, calls } = fakeApi([card('a', status, 'D2')]);
      expect((await advanceCtoCard(api, input)).step).toBe(step);
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    }
  });
  it('an approval of an older version does not approve the new one: old pending card is cancelled, new one created', async () => {
    const { api, calls } = fakeApi([card('old-pending', 'pending', 'D1'), card('old-approved', 'approved', 'D1')]);
    const r = await advanceCtoCard(api, input);
    expect(r).toEqual({ step: 'requested', approvalId: 'new-card', cancelledStale: ['old-pending'] });
    expect(calls.some((c) => c.route === '/approvals/old-pending/cancel')).toBe(true);
    expect(calls.some((c) => c.route.includes('old-approved'))).toBe(false);
  });
  it('dry run writes nothing', async () => {
    const { api, calls } = fakeApi([card('old', 'pending', 'D1')]);
    const r = await advanceCtoCard(api, input, { dryRun: true });
    expect(r).toEqual({ step: 'requested', approvalId: '(dry-run)', cancelledStale: ['old'] });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
