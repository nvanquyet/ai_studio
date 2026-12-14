import { describe, expect, it } from 'vitest';
import {
  approvalRulesSchema, buildExecutionPolicy, buildIssue, buildProjectPayload, canStart, CTO_USER_ID, pickReviewer, pickStartable,
  projectSchema, studioSchema, uniqueTitle, type AgentRef,
} from '../src/index.js';

const studio = studioSchema.parse({
  version: 1,
  company: { name: 'T' },
  providers: { claude: { maxConcurrent: 3 }, openai: { maxConcurrent: 2 } },
  adapterProvider: { claude_local: 'claude', codex_local: 'openai' },
  departments: [
    { id: 'engineering', name: 'Engineering', adapter: 'codex_local', account: 'codex-b', roles: [{ id: 'lead', title: 'Lead' }], reviewers: ['qa', 'security'], maxConcurrent: 2 },
    { id: 'qa', name: 'QA', adapter: 'claude_local', account: 'claude-a', roles: [{ id: 'qa', title: 'QA' }], reviewers: ['engineering'], maxConcurrent: 2 },
    { id: 'security', name: 'Security', adapter: 'claude_local', account: 'claude-a', roles: [{ id: 'sec', title: 'Sec' }], reviewers: [], maxConcurrent: 1 },
    { id: 'art', name: 'Art', adapter: 'claude_local', account: 'claude-a', roles: [{ id: 'artist', title: 'A' }], reviewers: ['security', 'qa'], maxConcurrent: 3 },
  ],
  profiles: { all: ['engineering', 'qa', 'security', 'art'] },
});
const rules = approvalRulesSchema.parse({
  version: 1, l2: { paths: ['design/**'], labels: ['gameplay-change'], budgetRatio: 0.8 }, l0: { labels: ['bugfix'] },
});
const A = (id: string, department: string, provider: string | null, isLead = true): AgentRef => ({ id, department, provider, isLead });
const agents = [A('eng1', 'engineering', 'openai'), A('qa1', 'qa', 'claude'), A('sec1', 'security', 'claude'), A('art1', 'art', 'claude')];

describe('pickReviewer', () => {
  it('prefers a reviewer on a different provider', () => {
    // engineering(openai) reviewers [qa(claude), security(claude)] -> qa, first different
    expect(pickReviewer(studio, 'engineering', agents)?.id).toBe('qa1');
  });
  it('falls back to the first reviewer when all share the provider', () => {
    // art(claude) reviewers [security(claude), qa(claude)] -> security (first)
    expect(pickReviewer(studio, 'art', agents)?.id).toBe('sec1');
  });
  it('skips departments without an agent and the worker\'s own department', () => {
    expect(pickReviewer(studio, 'art', agents.filter((a) => a.department !== 'security'))?.id).toBe('qa1');
  });
  it('returns null when the department has no reviewers', () => {
    expect(pickReviewer(studio, 'security', agents)).toBeNull();
  });
  it('picks a different provider even when it is listed later', () => {
    const s = studioSchema.parse({ ...studio, departments: studio.departments.map((d) => (d.id === 'qa' ? { ...d, reviewers: ['art', 'engineering'] } : d)) });
    expect(pickReviewer(s, 'qa', agents)?.id).toBe('eng1');
  });
  it('rejects an unknown department', () => {
    expect(() => pickReviewer(studio, 'nope', agents)).toThrow(/unknown department/);
  });
});

describe('buildExecutionPolicy', () => {
  it('review only', () => {
    expect(buildExecutionPolicy({ reviewer: agents[1]!, requiresCto: false })?.stages.map((s) => s.type)).toEqual(['review']);
  });
  it('review then CTO approval for L2', () => {
    const p = buildExecutionPolicy({ reviewer: agents[1]!, requiresCto: true })!;
    expect(p.stages.map((s) => s.type)).toEqual(['review', 'approval']);
    expect(p.stages[1]).toEqual({ type: 'approval', participants: [{ type: 'user', userId: CTO_USER_ID }] });
    expect(p.commentRequired).toBe(true);
  });
  it('CTO only when there is no reviewer, none when neither', () => {
    expect(buildExecutionPolicy({ reviewer: null, requiresCto: true })?.stages.map((s) => s.type)).toEqual(['approval']);
    expect(buildExecutionPolicy({ reviewer: null, requiresCto: false })).toBeNull();
  });
});

describe('buildIssue', () => {
  const req = { title: 'Add jump', description: 'd', department: 'engineering', assignee: agents[0]! };
  it('a plain feature gets a review stage only', () => {
    const r = buildIssue(studio, rules, { ...req, labels: ['feature'] }, agents, 'proj1');
    expect(r.level).toBe('L1');
    expect(r.payload.executionPolicy?.stages.map((s) => s.type)).toEqual(['review']);
    expect(r.payload).toMatchObject({ status: 'todo', assigneeAgentId: 'eng1', projectId: 'proj1', priority: 'medium' });
  });
  it('an L2 label is reported with why, but adds no approval stage: the CTO decides once, at the merge gate', () => {
    const r = buildIssue(studio, rules, { ...req, labels: ['gameplay-change'] }, agents);
    expect(r.level).toBe('L2');
    expect(r.payload.executionPolicy?.stages.map((s) => s.type)).toEqual(['review']);
    expect(r.reasons[0]).toMatch(/gameplay-change/);
  });
  it('budget at the limit escalates to the CTO', () => {
    expect(buildIssue(studio, rules, { ...req, budgetRatio: 0.85 }, agents).level).toBe('L2');
  });
  it('warns and omits the review stage when nobody can review', () => {
    const r = buildIssue(studio, rules, { ...req, department: 'security', assignee: agents[2]! }, agents);
    expect(r.payload.executionPolicy).toBeUndefined();
    expect(r.warnings[0]).toMatch(/no reviewer/);
  });
  it('never makes the assignee review their own work', () => {
    const r = buildIssue(studio, rules, { ...req, assignee: agents[1]! }, agents);
    expect(r.warnings.join()).toMatch(/assignee/);
    expect(r.payload.executionPolicy).toBeUndefined();
  });
});

describe('uniqueTitle', () => {
  it('is stable for one instant and differs across minutes', () => {
    const a = uniqueTitle('T', new Date('2026-12-14T08:05:00Z'));
    expect(a).toBe('T [2612140805]');
    expect(uniqueTitle('T', new Date('2026-12-14T08:06:00Z'))).not.toBe(a);
  });
});

describe('buildProjectPayload', () => {
  const project = projectSchema.parse({ version: 1, id: 'sandbox', name: 'Sandbox', repo: 'C:/x/projects/sandbox', engine: 'web', test: { command: 'npm test' } });
  it('creates an isolated git_worktree policy outside the repo', () => {
    const p = buildProjectPayload(project, 'C:/x/projects/_worktrees/sandbox');
    expect(p.executionWorkspacePolicy).toMatchObject({ enabled: true, defaultMode: 'isolated_workspace', allowIssueOverride: false });
    expect(p.executionWorkspacePolicy.workspaceStrategy).toMatchObject({ type: 'git_worktree', baseRef: 'main', worktreeParentDir: 'C:/x/projects/_worktrees/sandbox' });
    expect(p.workspace).toMatchObject({ sourceType: 'git_repo', cwd: 'C:/x/projects/sandbox', isPrimary: true });
  });
});

describe('concurrency', () => {
  it('stops at the department cap', () => {
    expect(canStart(studio, [{ department: 'security' }], 'security')).toEqual({ ok: false, reason: 'department_full' });
    expect(canStart(studio, [], 'security').ok).toBe(true);
  });
  it('stops at the provider cap shared by departments', () => {
    const running = [{ department: 'qa' }, { department: 'qa' }, { department: 'art' }]; // claude = 3
    expect(canStart(studio, running, 'security')).toEqual({ ok: false, reason: 'provider_full' });
    expect(canStart(studio, running, 'engineering').ok).toBe(true); // other provider
  });
  it('pickStartable respects caps while admitting in order', () => {
    // claude cap 3, security dept cap 1: qa, qa, security, security(second blocked by dept), art(blocked by provider)
    expect(pickStartable(studio, [], ['qa', 'qa', 'security', 'security', 'art'])).toEqual(['qa', 'qa', 'security']);
  });
  it('rejects an unknown department', () => {
    expect(() => canStart(studio, [], 'nope')).toThrow();
  });
});

import { ensureLabels, labelNames, type PaperclipApi } from '../src/index.js';

describe('ensureLabels', () => {
  const fake = (initial: { id: string; name: string }[]) => {
    const labels = [...initial]; const calls: string[] = [];
    const api: PaperclipApi = {
      async request<T>(method: string, route: string, body?: unknown): Promise<T> {
        calls.push(`${method} ${route}`);
        if (method === 'GET') return labels as T;
        const l = { id: 'new-' + (body as { name: string }).name, name: (body as { name: string }).name };
        labels.push(l);
        return l as T;
      },
    };
    return { api, calls };
  };
  it('creates only the missing labels and keeps the order', async () => {
    const { api, calls } = fake([{ id: 'L1', name: 'Feature' }]);
    expect(await ensureLabels(api, 'c', ['gameplay-change', 'feature'])).toEqual(['new-gameplay-change', 'L1']);
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });
  it('is idempotent and collapses duplicates and blanks', async () => {
    const { api, calls } = fake([]);
    await ensureLabels(api, 'c', ['a', 'A', ' ', 'a']);
    const second = calls.length;
    await ensureLabels(api, 'c', ['a']);
    expect(calls.slice(second).some((c) => c.startsWith('POST'))).toBe(false);
  });
  it('makes no request for an empty list', async () => {
    const { api, calls } = fake([]);
    expect(await ensureLabels(api, 'c', [])).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('reads label names off an issue', () => {
    expect(labelNames({ labels: [{ name: 'bugfix' }] })).toEqual(['bugfix']);
    expect(labelNames({})).toEqual([]);
  });
});
