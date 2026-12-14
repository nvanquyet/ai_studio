import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildSnapshot, loadConfig, toCard, type RawAgent, type RawIssue, type SnapshotInput } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { studio, projects } = loadConfig(path.resolve(here, '../../../config'), (d) => readdirSync(d));
const project = projects.find((p) => p.id === 'demo')!;
const agent = (department: string, role: string, status = 'idle'): RawAgent => ({ id: `a-${department}-${role}`, name: `${department}/${role}`, status, metadata: { studio: { department, role, project: 'demo', account: { id: 'local-claude' } } } });
const agents = [agent('engineering', 'lead-programmer', 'running'), agent('qa', 'qa-lead'), agent('pmo', 'producer', 'error'), { ...agent('pmo', 'producer'), id: 'other', metadata: { studio: { department: 'pmo', role: 'producer', project: 'other' } } } as RawAgent];
const issue = (o: Partial<RawIssue>): RawIssue => ({ id: 'i1', identifier: 'AIG-7', title: 'Do it', status: 'in_progress', projectId: 'pc1', assigneeAgentId: 'a-engineering-lead-programmer', ...o });
const base = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({ studio, projects, project, agents, issues: [issue({})], approvals: [], routines: [], runs: [], activity: [], paperclipProjectId: 'pc1', now: new Date('2026-12-14T00:00:00Z'), ...over });

describe('buildSnapshot', () => {
  it('has the CTO in the centre and one node per department, ring layout', () => {
    const s = buildSnapshot(base());
    const depts = s.nodes.filter((n) => n.kind === 'department');
    expect(depts).toHaveLength(studio.departments.length);
    expect(s.nodes.find((n) => n.id === 'cto')).toMatchObject({ x: 0, y: 0 });
    for (const d of depts) expect(Math.hypot(d.x, d.y)).toBeCloseTo(10, 5);
  });
  it('is deterministic (same input, same positions)', () => {
    expect(buildSnapshot(base())).toEqual(buildSnapshot(base()));
  });
  it('marks departments outside the profile as off and keeps only this project\'s agents', () => {
    const s = buildSnapshot(base());
    expect(s.nodes.find((n) => n.id === 'dept:audio')!.status).toBe('off'); // lean profile has no audio
    expect(s.nodes.filter((n) => n.kind === 'agent')).toHaveLength(3);
    expect(s.nodes.find((n) => n.id === 'agent:other')).toBeUndefined();
  });
  it('department status follows its agents: error beats running beats idle; live runs make an agent running', () => {
    const s = buildSnapshot(base({ runs: [{ agentId: 'a-qa-qa-lead' }] }));
    expect(s.nodes.find((n) => n.id === 'dept:pmo')!.status).toBe('error');
    expect(s.nodes.find((n) => n.id === 'dept:engineering')!.status).toBe('running');
    expect(s.nodes.find((n) => n.id === 'agent:a-qa-qa-lead')!.status).toBe('running');
    expect(s.stats).toMatchObject({ running: 2, error: 1 });
  });
  it('issues in flight hang above their holder with an animated works edge; done issues are not drawn', () => {
    const s = buildSnapshot(base({ issues: [issue({}), issue({ id: 'i2', status: 'done' }), issue({ id: 'i3', projectId: 'elsewhere' })] }));
    expect(s.nodes.filter((n) => n.kind === 'issue').map((n) => n.ref)).toEqual(['i1']);
    expect(s.edges.find((e) => e.kind === 'works')).toMatchObject({ from: 'agent:a-engineering-lead-programmer', to: 'issue:i1', active: true });
  });
  it('a review in progress links the issue to the reviewing agent; an approval stage links it to the CTO', () => {
    const rev = buildSnapshot(base({ issues: [issue({ status: 'in_review', executionState: { currentStageType: 'review', currentParticipant: { type: 'agent', agentId: 'a-qa-qa-lead' } } })] }));
    expect(rev.edges.find((e) => e.kind === 'reviewing')).toMatchObject({ from: 'issue:i1', to: 'agent:a-qa-qa-lead' });
    const appr = buildSnapshot(base({ issues: [issue({ status: 'in_review', executionState: { currentStageType: 'approval', currentParticipant: { type: 'user', userId: 'local-board' } } })] }));
    expect(appr.edges.find((e) => e.kind === 'approval')).toMatchObject({ from: 'issue:i1', to: 'cto' });
  });
  it('pending approvals become cards on the graph, linked to the CTO and to their issue; decided ones disappear', () => {
    const pending = { id: 'ap1', status: 'pending', createdAt: '2026-12-14T00:00:00Z', payload: { kind: 'studio-l2-merge', issueId: 'i1', issueIdentifier: 'AIG-7', title: 'Approve merge: AIG-7', summary: 's', reasons: ['label gameplay-change'], changedPaths: ['design/gdd/a.md'], checks: { qa: 'pass', crossReview: 'approved' } } };
    const s = buildSnapshot(base({ approvals: [pending, { ...pending, id: 'ap2', status: 'approved' }] }));
    expect(s.cards).toHaveLength(1);
    expect(s.cards[0]).toMatchObject({ approvalId: 'ap1', kind: 'studio-l2-merge', issueIdentifier: 'AIG-7', changedPaths: ['design/gdd/a.md'], checks: { qa: 'pass' } });
    expect(s.nodes.find((n) => n.id === 'cto')).toMatchObject({ status: 'waiting', sub: '1 waiting' });
    expect(s.edges.filter((e) => e.from === 'card:ap1').map((e) => e.to).sort()).toEqual(['cto', 'issue:i1']);
    expect(s.stats.pendingCards).toBe(1);
  });
  it('routines are shown for the selected project only', () => {
    const s = buildSnapshot(base({ routines: [{ id: 'r1', title: '[demo] Daily standup', status: 'paused', triggers: [{ kind: 'schedule', cronExpression: '0 8 * * *' }] }, { id: 'r2', title: '[other] X', status: 'active' }] }));
    expect(s.routines).toEqual([{ id: 'r1', title: '[demo] Daily standup', status: 'paused', schedule: '0 8 * * *', assignee: null }]);
  });
});

describe('toCard', () => {
  it('copes with an approval that is not from the studio gate', () => {
    const c = toCard({ id: 'abcdef123456', type: 'hire_agent', status: 'pending', payload: { name: 'New artist', description: 'Hire' } }, new Map());
    expect(c).toMatchObject({ title: 'New artist', summary: 'Hire', kind: 'hire_agent', issueId: null });
  });
});
