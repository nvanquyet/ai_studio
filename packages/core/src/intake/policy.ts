import { classifyChange, type ApprovalRules } from '../classifier.js';
import type { DepartmentConfig, ProjectConfig, StudioConfig } from '../config.js';

/** User id of the human CTO in Paperclip local trusted mode. */
export const CTO_USER_ID = 'local-board';

export interface AgentRef {
  id: string;
  /** studio department id (from agent metadata.studio.department) */
  department: string;
  /** provider key (claude, openai, ...) or null when unmapped */
  provider: string | null;
  /** true for the first role of the department */
  isLead: boolean;
}

const providerOf = (studio: StudioConfig, dept: DepartmentConfig): string | null => studio.adapterProvider[dept.adapter] ?? null;

/**
 * Choose who reviews a task done by `workerDepartment`.
 * Candidates are the department's configured reviewer departments, taken in order, lead agent first.
 * A reviewer on a DIFFERENT provider than the worker wins over the same provider, because two agents of one model tend to share blind spots.
 * Never returns an agent of the worker's own department. Null when no reviewer is available.
 */
export function pickReviewer(studio: StudioConfig, workerDepartment: string, agents: readonly AgentRef[]): AgentRef | null {
  const worker = studio.departments.find((d) => d.id === workerDepartment);
  if (!worker) throw new Error(`unknown department "${workerDepartment}"`);
  const workerProvider = providerOf(studio, worker);

  const candidates: AgentRef[] = [];
  for (const rid of worker.reviewers) {
    if (rid === workerDepartment) continue;
    const pool = agents.filter((a) => a.department === rid);
    const lead = pool.find((a) => a.isLead) ?? pool[0];
    if (lead) candidates.push(lead);
  }
  if (candidates.length === 0) return null;
  const different = candidates.find((c) => c.provider === null || workerProvider === null ? false : c.provider !== workerProvider);
  return different ?? candidates[0]!;
}

export type PolicyStage =
  | { type: 'review'; participants: { type: 'agent'; agentId: string }[] }
  | { type: 'approval'; participants: { type: 'user'; userId: string }[] };

export interface ExecutionPolicy {
  mode: 'normal';
  commentRequired: true;
  stages: PolicyStage[];
}

export interface PolicyInput {
  reviewer: AgentRef | null;
  /** true when the task is known to need the CTO before it starts (L2 label / budget) */
  requiresCto: boolean;
  ctoUserId?: string;
}

/** Stages for a task: review by another department (when one exists), then the CTO approval stage for L2. Null = no policy needed. */
export function buildExecutionPolicy(input: PolicyInput): ExecutionPolicy | null {
  const stages: PolicyStage[] = [];
  if (input.reviewer) stages.push({ type: 'review', participants: [{ type: 'agent', agentId: input.reviewer.id }] });
  if (input.requiresCto) stages.push({ type: 'approval', participants: [{ type: 'user', userId: input.ctoUserId ?? CTO_USER_ID }] });
  if (stages.length === 0) return null;
  return { mode: 'normal', commentRequired: true, stages };
}

export interface IntakeRequest {
  title: string;
  description: string;
  department: string;
  labels?: string[];
  priority?: 'low' | 'medium' | 'high' | 'critical';
  /** The agent that will do the work. */
  assignee: AgentRef;
  /** Spent / monthly budget of the department, 0-1. */
  budgetRatio?: number;
}

export interface IssuePayload {
  title: string;
  description: string;
  status: 'todo';
  priority: string;
  assigneeAgentId: string;
  projectId?: string;
  labels?: string[];
  executionPolicy?: ExecutionPolicy;
}

export interface IntakeResult {
  payload: IssuePayload;
  level: 'L0' | 'L1' | 'L2';
  /** why the CTO stage was added */
  reasons: string[];
  reviewer: AgentRef | null;
  warnings: string[];
}

/**
 * Pure: turn a work request into the issue we send to Paperclip.
 * Paths are unknown at intake, so only labels and budget can put the CTO stage in upfront; the merge gate re-checks real paths later
 * and holds the merge for the CTO even when intake did not (see decideMerge). Intake is a convenience, the merge gate is the guarantee.
 */
export function buildIssue(studio: StudioConfig, rules: ApprovalRules, req: IntakeRequest, agents: readonly AgentRef[], projectId?: string): IntakeResult {
  const warnings: string[] = [];
  const labels = req.labels ?? [];
  const cls = classifyChange(rules, { changedPaths: [], labels, budgetRatio: req.budgetRatio });
  const reviewer = pickReviewer(studio, req.department, agents);
  if (!reviewer) warnings.push(`no reviewer available for department "${req.department}": cross-review will be skipped`);
  else if (reviewer.id === req.assignee.id) warnings.push('reviewer is the assignee; review stage dropped');

  const usable = reviewer && reviewer.id !== req.assignee.id ? reviewer : null;
  // The CTO decides ONCE, at the merge gate, with a card bound to the exact change. No approval stage on the issue: it would ask the same question twice.
  const policy = buildExecutionPolicy({ reviewer: usable, requiresCto: false });
  const payload: IssuePayload = {
    title: req.title,
    description: req.description,
    status: 'todo',
    priority: req.priority ?? 'medium',
    assigneeAgentId: req.assignee.id,
    ...(projectId ? { projectId } : {}),
    ...(labels.length ? { labels } : {}),
    ...(policy ? { executionPolicy: policy } : {}),
  };
  return { payload, level: cls.level, reasons: cls.reasons, reviewer: usable, warnings };
}

/** Paperclip de-duplicates issues with identical title+description, so repeated work on a theme needs a distinct title. */
export function uniqueTitle(title: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(2, 12); // yymmddhhmm
  return `${title} [${stamp}]`;
}

export interface ProjectPayload {
  name: string;
  description: string;
  workspace: { sourceType: 'git_repo'; cwd: string; defaultRef: string; isPrimary: true };
  executionWorkspacePolicy: {
    enabled: true;
    defaultMode: 'isolated_workspace';
    allowIssueOverride: false;
    workspaceStrategy: { type: 'git_worktree'; baseRef: string; branchTemplate: string; worktreeParentDir: string };
  };
}

/**
 * Paperclip project that gives every issue its own git worktree. The worktree parent directory lives OUTSIDE the repo
 * so the main checkout never shows untracked worktrees (the merge gate refuses a dirty main checkout).
 */
export function buildProjectPayload(project: ProjectConfig, worktreeParentDir: string, baseRef = 'main'): ProjectPayload {
  return {
    name: project.name,
    description: `Engine: ${project.engine}. Test command: ${project.test.command}`,
    workspace: { sourceType: 'git_repo', cwd: project.repo, defaultRef: baseRef, isPrimary: true },
    executionWorkspacePolicy: {
      enabled: true,
      defaultMode: 'isolated_workspace',
      allowIssueOverride: false,
      workspaceStrategy: { type: 'git_worktree', baseRef, branchTemplate: '{{issue.identifier}}-{{slug}}', worktreeParentDir },
    },
  };
}
