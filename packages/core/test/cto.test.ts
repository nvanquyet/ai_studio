import { describe, expect, it } from 'vitest';
import { buildCtoRequest, changeDigest, ctoStateFor } from '../src/index.js';

const dg = (paths: string[], diff = 'd', un: { path: string; content: string }[] = []) => changeDigest(paths, diff, un);

describe('changeDigest', () => {
  it('is stable for the same change regardless of order', () => {
    expect(dg(['b', 'a'], 'x', [{ path: 'n2', content: '2' }, { path: 'n1', content: '1' }])).toBe(dg(['a', 'b'], 'x', [{ path: 'n1', content: '1' }, { path: 'n2', content: '2' }]));
  });
  it('changes when a file, the diff or an untracked file changes', () => {
    const base = dg(['a'], 'x', [{ path: 'n', content: '1' }]);
    expect(dg(['a', 'b'], 'x', [{ path: 'n', content: '1' }])).not.toBe(base);
    expect(dg(['a'], 'y', [{ path: 'n', content: '1' }])).not.toBe(base);
    expect(dg(['a'], 'x', [{ path: 'n', content: '2' }])).not.toBe(base);
  });
  it('does not confuse a path boundary with content', () => {
    expect(dg(['ab'], '')).not.toBe(dg(['a', 'b'], ''));
  });
});

describe('buildCtoRequest', () => {
  const p = buildCtoRequest({ issueId: 'i1', issueIdentifier: 'AIG-9', title: 'Change jump', level: 'L2', reasons: ['label "gameplay-change" requires CTO approval'], changedPaths: Array.from({ length: 25 }, (_, n) => `f${n}.md`), digest: 'abc', qa: 'pass', crossReview: 'approved' });
  it('carries the binding fields and a readable summary', () => {
    expect(p).toMatchObject({ kind: 'studio-l2-merge', issueId: 'i1', changeDigest: 'abc', title: 'Approve merge: AIG-9 Change jump' });
    expect(p.summary).toMatch(/Why L2: label "gameplay-change"/);
    expect(p.summary).toMatch(/Files \(25\).*\+5 more/);
    expect(p.changedPaths).toHaveLength(25);
  });
});

describe('ctoStateFor', () => {
  const card = (id: string, status: string, digest = 'D', issueId = 'i1') => ({ id, status, payload: { kind: 'studio-l2-merge', issueId, changeDigest: digest } });
  it('none when there is no card for this change', () => {
    expect(ctoStateFor([], 'i1', 'D')).toEqual({ state: 'none' });
    expect(ctoStateFor([card('a', 'approved', 'OLD')], 'i1', 'D')).toEqual({ state: 'none' }); // approval of an older version
    expect(ctoStateFor([card('a', 'approved', 'D', 'other')], 'i1', 'D')).toEqual({ state: 'none' });
    expect(ctoStateFor([{ id: 'x', status: 'approved', payload: { kind: 'hire' } }], 'i1', 'D')).toEqual({ state: 'none' });
  });
  it('reports pending, approved, rejected and revision requested', () => {
    expect(ctoStateFor([card('a', 'pending')], 'i1', 'D')).toEqual({ state: 'pending', id: 'a' });
    expect(ctoStateFor([card('a', 'approved')], 'i1', 'D')).toEqual({ state: 'approved', id: 'a' });
    expect(ctoStateFor([card('a', 'rejected')], 'i1', 'D')).toEqual({ state: 'rejected', id: 'a' });
    expect(ctoStateFor([card('a', 'revision_requested')], 'i1', 'D')).toEqual({ state: 'revision_requested', id: 'a' });
  });
  it('approved beats an older rejected card for the same digest; cancelled is ignored', () => {
    expect(ctoStateFor([card('r', 'rejected'), card('a', 'approved')], 'i1', 'D')).toEqual({ state: 'approved', id: 'a' });
    expect(ctoStateFor([card('c', 'cancelled')], 'i1', 'D')).toEqual({ state: 'none' });
  });
});
