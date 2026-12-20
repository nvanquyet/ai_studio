import type { ProjectConfig, StudioConfig } from '../config.js';

/** Raw rows as Paperclip returns them. Only the fields the console reads. */
export interface RawAgent { id: string; name: string; status?: string; role?: string; title?: string; adapterType?: string; metadata?: { studio?: { department?: string; role?: string; project?: string; provider?: string; account?: { id?: string; label?: string; kind?: string; systemLogin?: boolean } } } | null }
export interface RawIssue {
  id: string; identifier?: string; title: string; status: string; priority?: string; projectId?: string | null; assigneeAgentId?: string | null; assigneeUserId?: string | null;
  updatedAt?: string; executionState?: { currentStageType?: string | null; currentParticipant?: { type?: string; agentId?: string | null; userId?: string | null } | null } | null;
}
export interface RawApproval { id: string; type?: string; status: string; createdAt?: string; payload?: Record<string, unknown> | null; decisionNote?: string | null }
export interface RawRoutine { id: string; title: string; status?: string; assigneeAgentId?: string | null; triggers?: { kind: string; cronExpression?: string | null; enabled?: boolean }[] }
export interface RawRun { agentId?: string | null; issueId?: string | null; status?: string }
export interface RawActivity { id: string; action: string; actorName?: string | null; entityType?: string; createdAt: string; details?: Record<string, unknown> | null }

export interface Vec3 { x: number; y: number; z: number }
export type NodeKind = 'cto' | 'department' | 'agent' | 'issue' | 'card';
export type NodeStatus = 'running' | 'idle' | 'error' | 'paused' | 'off' | 'waiting' | 'ok';
export interface GraphNode extends Vec3 {
  id: string; kind: NodeKind; label: string; sub?: string; status: NodeStatus;
  department?: string; ref?: string; account?: string;
}
export type EdgeKind = 'reports' | 'review' | 'works' | 'reviewing' | 'approval' | 'member';
export interface GraphEdge { from: string; to: string; kind: EdgeKind; active: boolean }

export interface CtoCard {
  id: string; approvalId: string; title: string; summary: string; issueId: string | null; issueIdentifier: string | null;
  reasons: string[]; changedPaths: string[]; checks: { qa?: string; crossReview?: string }; status: string; createdAt: string | null;
  /** studio-l2-merge cards are decided with the merge gate; other kinds (hire, budget) are plain approvals */
  kind: string; decisionNote: string | null;
}

export interface Snapshot {
  at: string;
  company: string;
  project: { id: string; name: string; profile: string; engine: string; engineVersion?: string } | null;
  projects: { id: string; name: string }[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  cards: CtoCard[];
  routines: { id: string; title: string; status: string; schedule: string | null; assignee: string | null }[];
  activity: { id: string; text: string; at: string }[];
  stats: { agents: number; running: number; error: number; openIssues: number; blocked: number; pendingCards: number };
}

export interface SnapshotInput {
  studio: StudioConfig;
  projects: readonly ProjectConfig[];
  project: ProjectConfig | null;
  agents: readonly RawAgent[];
  issues: readonly RawIssue[];
  approvals: readonly RawApproval[];
  routines: readonly RawRoutine[];
  runs: readonly RawRun[];
  activity: readonly RawActivity[];
  /** the Paperclip project id of `project` (issues are filtered by it); null = all */
  paperclipProjectId?: string | null;
  now: Date;
}

const ACTIVE_ISSUE = new Set(['todo', 'in_progress', 'in_review', 'blocked']);
const R_DEPT = 10;
const R_AGENT = 1.7;

const statusOf = (a: RawAgent, runningIds: ReadonlySet<string>): NodeStatus => {
  if (runningIds.has(a.id) || a.status === 'running') return 'running';
  if (a.status === 'error') return 'error';
  if (a.status === 'paused') return 'paused';
  return 'idle';
};

/** Map a Paperclip approval row to a card. Cards of the studio gate carry their own payload; others fall back to type + payload text. */
export function toCard(a: RawApproval, issueIdentifierById: ReadonlyMap<string, string>): CtoCard {
  const p = a.payload ?? {};
  const kind = typeof p.kind === 'string' ? p.kind : (a.type ?? 'approval');
  const issueId = typeof p.issueId === 'string' ? p.issueId : null;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const checks = (p.checks && typeof p.checks === 'object' ? p.checks : {}) as { qa?: string; crossReview?: string };
  return {
    id: a.id, approvalId: a.id,
    title: typeof p.title === 'string' ? p.title : (typeof p.name === 'string' ? p.name : `${a.type ?? 'approval'} ${a.id.slice(0, 8)}`),
    summary: typeof p.summary === 'string' ? p.summary : (typeof p.description === 'string' ? p.description : ''),
    issueId, issueIdentifier: (typeof p.issueIdentifier === 'string' ? p.issueIdentifier : null) ?? (issueId ? issueIdentifierById.get(issueId) ?? null : null),
    reasons: strs(p.reasons), changedPaths: strs(p.changedPaths), checks,
    status: a.status, createdAt: a.createdAt ?? null, kind, decisionNote: a.decisionNote ?? null,
  };
}

/**
 * Build everything the console draws, as plain data. Deterministic: same input, same positions (so the picture does not jump
 * between refreshes). World units: x/y on the floor, z up; the renderer projects them as 2D, 2.5D (isometric) or 3D.
 */
export function buildSnapshot(i: SnapshotInput): Snapshot {
  const { studio, project } = i;
  const enabled = new Set(project ? studio.profiles[project.profile] ?? [] : studio.departments.map((d) => d.id));
  const agents = i.agents.filter((a) => !project || a.metadata?.studio?.project === project.id);
  const runningIds = new Set(i.runs.filter((r) => r.agentId).map((r) => r.agentId as string));
  const issueIdent = new Map(i.issues.map((x) => [x.id, x.identifier ?? x.id.slice(0, 8)]));

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const cards = i.approvals.filter((a) => a.status === 'pending' || a.status === 'revision_requested').map((a) => toCard(a, issueIdent));

  nodes.push({ id: 'cto', kind: 'cto', label: 'CTO Agent', sub: `${cards.length} waiting`, status: cards.length ? 'waiting' : 'ok', x: 0, y: 0, z: 4 });

  const n = studio.departments.length;
  const deptPos = new Map<string, Vec3>();
  studio.departments.forEach((d, idx) => {
    const ang = (idx / n) * Math.PI * 2 - Math.PI / 2;
    const pos = { x: Math.cos(ang) * R_DEPT, y: Math.sin(ang) * R_DEPT, z: 1.2 };
    deptPos.set(d.id, pos);
    const mine = agents.filter((a) => a.metadata?.studio?.department === d.id);
    const states = mine.map((a) => statusOf(a, runningIds));
    const status: NodeStatus = !enabled.has(d.id) ? 'off' : states.includes('error') ? 'error' : states.includes('running') ? 'running' : 'idle';
    nodes.push({ id: `dept:${d.id}`, kind: 'department', label: d.name, sub: `${d.adapter}${d.model ? ' / ' + d.model : ''}`, status, department: d.id, ...pos });
    edges.push({ from: `dept:${d.id}`, to: 'cto', kind: 'reports', active: states.includes('running') });
    for (const r of d.reviewers) edges.push({ from: `dept:${d.id}`, to: `dept:${r}`, kind: 'review', active: false });
  });

  // agents orbit their department
  const agentPos = new Map<string, Vec3>();
  for (const d of studio.departments) {
    const base = deptPos.get(d.id)!;
    const mine = agents.filter((a) => a.metadata?.studio?.department === d.id).sort((a, b) => (a.name < b.name ? -1 : 1));
    const outward = Math.atan2(base.y, base.x);
    mine.forEach((a, k) => {
      const ang = outward + ((k - (mine.length - 1) / 2) * 0.9);
      const pos = { x: base.x + Math.cos(ang) * R_AGENT * 1.3, y: base.y + Math.sin(ang) * R_AGENT * 1.3, z: 1.6 };
      agentPos.set(a.id, pos);
      const acc = a.metadata?.studio?.account;
      nodes.push({ id: `agent:${a.id}`, kind: 'agent', label: a.metadata?.studio?.role ?? a.title ?? a.name, sub: a.title, status: statusOf(a, runningIds), department: d.id, ref: a.id, account: acc?.id, ...pos });
      edges.push({ from: `agent:${a.id}`, to: `dept:${d.id}`, kind: 'member', active: false });
    });
  }

  // issues in flight, floating above whoever holds them
  const projectIssues = i.issues.filter((x) => ACTIVE_ISSUE.has(x.status) && (!i.paperclipProjectId || x.projectId === i.paperclipProjectId));
  for (const x of projectIssues.slice(0, 40)) {
    const holder = x.assigneeAgentId ? agentPos.get(x.assigneeAgentId) : undefined;
    if (!holder) continue;
    const pos = { x: holder.x * 0.82, y: holder.y * 0.82, z: 3.2 };
    const st: NodeStatus = x.status === 'blocked' ? 'error' : x.status === 'in_progress' ? 'running' : x.status === 'in_review' ? 'waiting' : 'idle';
    nodes.push({ id: `issue:${x.id}`, kind: 'issue', label: x.identifier ?? x.id.slice(0, 8), sub: x.title, status: st, ref: x.id, ...pos });
    edges.push({ from: `agent:${x.assigneeAgentId}`, to: `issue:${x.id}`, kind: 'works', active: x.status === 'in_progress' });
    const part = x.executionState?.currentParticipant;
    if (x.status === 'in_review' && part?.type === 'agent' && part.agentId && agentPos.has(part.agentId)) edges.push({ from: `issue:${x.id}`, to: `agent:${part.agentId}`, kind: 'reviewing', active: true });
    if (part?.type === 'user' || x.executionState?.currentStageType === 'approval') edges.push({ from: `issue:${x.id}`, to: 'cto', kind: 'approval', active: true });
  }

  // CTO cards in an arc above the CTO node; each is linked to its issue when that issue is in the graph
  cards.forEach((c, k) => {
    const ang = (k / Math.max(cards.length, 1)) * Math.PI * 2 - Math.PI / 2;
    nodes.push({ id: `card:${c.id}`, kind: 'card', label: c.issueIdentifier ?? 'approval', sub: c.title, status: 'waiting', ref: c.id, x: Math.cos(ang) * 3.4, y: Math.sin(ang) * 3.4, z: 7 });
    edges.push({ from: `card:${c.id}`, to: 'cto', kind: 'approval', active: true });
    if (c.issueId && nodes.some((nd) => nd.id === `issue:${c.issueId}`)) edges.push({ from: `card:${c.id}`, to: `issue:${c.issueId}`, kind: 'approval', active: true });
  });

  const agentName = new Map(i.agents.map((a) => [a.id, a.metadata?.studio?.role ?? a.name]));
  const routines = i.routines.map((r) => {
    const t = (r.triggers ?? []).find((x) => x.kind === 'schedule');
    return { id: r.id, title: r.title, status: r.status ?? 'unknown', schedule: t?.cronExpression ?? null, assignee: r.assigneeAgentId ? agentName.get(r.assigneeAgentId) ?? null : null };
  }).filter((r) => !project || r.title.startsWith(`[${project.id}]`));

  const open = projectIssues.length;
  return {
    at: i.now.toISOString(),
    company: studio.company.name,
    project: project ? { id: project.id, name: project.name, profile: project.profile, engine: project.engine, engineVersion: project.engineVersion } : null,
    projects: i.projects.map((p) => ({ id: p.id, name: p.name })),
    nodes, edges, cards, routines,
    activity: i.activity.slice(0, 12).map((a) => ({ id: a.id, at: a.createdAt, text: `${a.actorName ?? 'system'}: ${a.action.replace(/[._]/g, ' ')}` })),
    stats: {
      agents: agents.length,
      running: nodes.filter((x) => x.kind === 'agent' && x.status === 'running').length,
      error: nodes.filter((x) => x.kind === 'agent' && x.status === 'error').length,
      openIssues: open, blocked: projectIssues.filter((x) => x.status === 'blocked').length, pendingCards: cards.length,
    },
  };
}
