import { spawnSync } from 'node:child_process';
import { realpathSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { classifyChange, type ApprovalRules } from '../classifier.js';
import { departmentsForProfile, type ProjectConfig, type StudioConfig } from '../config.js';
import { instance, stateOf } from '../agency/state.js';
import { worktrees } from '../agency/workspace.js';
import { isInside } from '../pathGuard.js';
import { routesFor, isActive, adapters, resolveAccount, type AccountsConfig } from '../accounts.js';
import { matchesAny } from '../glob.js';
import { changedPaths, diffText, isClean, realGit, untrackedPaths } from '../gate/git.js';
import { FORBIDDEN_PATHS } from '../gate/mergeGate.js';
import { issueGateState } from '../gate/issueState.js';
import { forecastFromIssues, type AgentDept, type IssueRow } from '../forecast/fromIssues.js';
import { at } from '../forecast/forecast.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';
import { scanSecrets } from '../security/secrets.js';
import { auditFile, auditStatus, listBackups } from '../ops/jobs.js';
import { toCard, type CtoCard, type RawApproval } from './model.js';
import { checkProject, worktreeDirOf } from '../pathGuard.js';
import type { PathVars } from '../paths.js';
import { studioDirs } from '../ops/studioData.js';

export interface FeatureCtx {
  api: PaperclipApi;
  studio: StudioConfig; rules: ApprovalRules; accounts: AccountsConfig; projects: readonly ProjectConfig[];
  aiStudio: string; instanceDir: string;
  /** Path variables; the studio's runtime data (reports, audit, backups) is under vars.DATA (see ops/studioData.ts). */
  vars: PathVars;
  companyId: string;
  now: Date;
}

interface RawAgent { id: string; name: string; status?: string; adapterType?: string; adapterConfig?: { model?: string }; reportsTo?: string | null; metadata?: { studio?: { department?: string; role?: string; project?: string; provider?: string; account?: { id?: string; label?: string; systemLogin?: boolean } } } | null }
interface RawIssue extends IssueRow {
  priority?: string; description?: string | null; createdAt?: string; updatedAt?: string; projectId?: string | null;
  executionPolicy?: { stages?: { type: string; participants?: { type: string; agentId?: string }[] }[] } | null;
  executionState?: { status?: string | null; currentStageType?: string | null; lastDecisionOutcome?: string | null } | null;
  currentExecutionWorkspace?: { cwd: string; branchName: string; baseRef?: string | null } | null;
}

const list = async <T>(ctx: FeatureCtx, route: string, key?: string): Promise<T[]> => { try { return asList<T>(await ctx.api.request('GET', route), key); } catch { return []; } };
const getProject = (ctx: FeatureCtx, id: string | null) => id ? ctx.projects.find((p) => p.id === id) ?? null : ctx.projects[0] ?? null;

async function projectScope(ctx: FeatureCtx, project: ProjectConfig) {
  const agents = (await list<RawAgent>(ctx, `/companies/${ctx.companyId}/agents`, 'agents')).filter((a) => a.metadata?.studio?.project === project.id);
  const pc = (await list<{ id: string; name: string }>(ctx, `/companies/${ctx.companyId}/projects`, 'projects')).find((p) => p.name === project.name);
  const issues = (await list<RawIssue>(ctx, `/companies/${ctx.companyId}/issues?limit=500`, 'issues')).filter((i) => !!pc && i.projectId === pc.id);
  return { agents, pc, issues };
}

// ---------------------------------------------------------------- files
export type FileKind = 'image' | 'model' | 'video' | 'text' | 'other';
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const VIDEO = new Set(['.mp4', '.webm']);
const TEXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.cs', '.ts', '.js', '.py', '.html', '.css', '.log', '.csv', '.xml', '.shader', '.toml']);
export const fileKind = (p: string): FileKind => { const e = path.extname(p).toLowerCase(); return IMAGE.has(e) ? 'image' : VIDEO.has(e) ? 'video' : e === '.glb' ? 'model' : TEXT.has(e) ? 'text' : 'other'; };
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary' };

/**
 * Resolve a file inside a task worktree for preview. Refuses anything outside the worktree, secrets-looking paths, symlink-free tricks
 * (the resolved path must stay below the worktree) and files over 8 MB. Pure besides the stat.
 */
export function resolveWorktreeFile(cwd: string, rel: string): { abs: string; mime: string; kind: FileKind } {
  if (!rel || rel.includes('\0') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw new Error('bad path');
  const norm = rel.replace(/\\/g, '/');
  if (norm.includes(':') || norm.split('/').some((s) => ['..','.git'].includes(s.toLowerCase()))) throw new Error('bad path');
  if (matchesAny(norm, FORBIDDEN_PATHS)) throw new Error('this file is not served (looks like a secret)');
  const root = path.resolve(cwd); const abs = path.resolve(root, norm);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('bad path');
  if (!isInside(realpathSync(root), realpathSync(abs))) throw new Error('bad link');
  const st = statSync(abs);
  if (!st.isFile()) throw new Error('not a file');
  if (st.size > 8 * 1024 * 1024) throw new Error('file too large to preview');
  const kind = fileKind(abs);
  return { abs, kind, mime: MIME[path.extname(abs).toLowerCase()] ?? (kind === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream') };
}

// ---------------------------------------------------------------- tasks
export interface TaskRow {
  id: string; identifier: string; title: string; status: string; priority: string; department: string | null; agent: string | null; labels: string[];
  level: 'L0' | 'L1' | 'L2'; reviewer: string | null; hasCtoStage: boolean; createdAt: string | null; updatedAt: string | null; hours: number | null; branch: string | null;
}
const roleOf = (a: RawAgent | undefined) => a?.metadata?.studio?.role ?? a?.name ?? null;

function taskRow(ctx: FeatureCtx, i: RawIssue, agents: Map<string, RawAgent>): TaskRow {
  const labels = (i.labels ?? []).map((l) => l.name);
  const rev = i.executionPolicy?.stages?.find((s) => s.type === 'review')?.participants?.[0]?.agentId;
  const a = i.assigneeAgentId ? agents.get(i.assigneeAgentId) : undefined;
  const cto = !!i.executionPolicy?.stages?.some((s) => s.type === 'approval');
  const lvl = classifyChange(ctx.rules, { changedPaths: [], labels }).level;
  return {
    id: i.id, identifier: i.identifier ?? i.id.slice(0, 8), title: i.title, status: i.status, priority: i.priority ?? 'medium',
    department: a?.metadata?.studio?.department ?? null, agent: roleOf(a), labels, level: cto ? 'L2' : lvl, reviewer: rev ? roleOf(agents.get(rev)) : null, hasCtoStage: cto,
    createdAt: i.createdAt ?? null, updatedAt: i.updatedAt ?? null, hours: i.startedAt && i.completedAt ? Math.round((Date.parse(i.completedAt) - Date.parse(i.startedAt)) / 36_000) / 100 : null,
    branch: i.currentExecutionWorkspace?.branchName ?? null,
  };
}

export async function tasksList(ctx: FeatureCtx, projectId: string | null): Promise<{ project: string | null; tasks: TaskRow[] }> {
  const project = getProject(ctx, projectId); if (!project) return { project: null, tasks: [] };
  const { agents, issues } = await projectScope(ctx, project);
  const am = new Map(agents.map((a) => [a.id, a]));
  const tasks = issues.filter((i) => i.status !== 'cancelled').map((i) => taskRow(ctx, i, am)).sort((a, b) => ((b.updatedAt ?? '') < (a.updatedAt ?? '') ? -1 : 1));
  return { project: project.id, tasks };
}

export type StepState = 'done' | 'current' | 'todo' | 'blocked';
export interface FlowStep { key: string; label: string; state: StepState; note?: string }
export interface TaskDetail {
  evidence?: import('../agency/state.js').Evidence; commits?: string[];
  task: TaskRow; description: string;
  comments: { who: string; at: string; body: string }[];
  workspace: { cwd: string; branch: string; base: string; exists: boolean } | null;
  files: { path: string; kind: FileKind; bytes: number | null }[];
  diff: string; diffTruncated: boolean;
  card: CtoCard | null; merged: boolean; steps: FlowStep[];
}

const isMerged = (repo: string, base: string, branch: string): boolean => {
  try { return realGit(repo, ['branch', '--merged', base]).split('\n').some((l) => l.replace('*', '').trim() === branch); } catch { return false; }
};

export async function taskDetail(ctx: FeatureCtx, projectId: string | null, ref: string): Promise<TaskDetail> {
  const project = getProject(ctx, projectId); if (!project) throw new Error('unknown project');
  const issue = await ctx.api.request<RawIssue>('GET', `/issues/${encodeURIComponent(ref)}`);
  const { agents, pc } = await projectScope(ctx, project);
  if (!pc || issue.projectId !== pc.id) throw Error('Task belongs to another project');
  const evidence = stateOf(instance(ctx.vars, project)).tasks[issue.id];
  const am = new Map(agents.map((a) => [a.id, a]));
  const row = taskRow(ctx, issue, am);
  const comments = (await list<{ authorAgentId?: string | null; authorUserId?: string | null; body?: string; createdAt: string }>(ctx, `/issues/${issue.id}/comments`))
    .map((c) => ({ who: c.authorAgentId ? roleOf(am.get(c.authorAgentId)) ?? 'agent' : c.authorUserId === 'local-board' ? 'Client' : 'system', at: c.createdAt, body: (c.body ?? '').slice(0, 6000) }))
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  const ws = evidence?.cwd && evidence.branch ? { cwd: evidence.cwd, branchName: evidence.branch, baseRef: evidence.base } : issue.currentExecutionWorkspace ?? null;
  if (ws && existsSync(ws.cwd) && !worktrees(project.repo).some((w) => !path.relative(ws.cwd,w.cwd))) throw Error('Unknown workspace');
  const base = ws?.baseRef ?? project.baseBranch;
  const exists = !!ws && existsSync(ws.cwd);
  let files: TaskDetail['files'] = []; let diff = ''; let truncated = false;
  if (ws && exists && ws.branchName && path.relative(project.repo,ws.cwd)) {
    const paths = evidence?.files ?? [...new Set([...changedPaths(ws.cwd, base), ...untrackedPaths(ws.cwd)])];
    files = paths.map((p) => ({ path: p, kind: fileKind(p), bytes: (() => { try { return statSync(path.join(ws.cwd, p)).size; } catch { return null; } })() }));
    diff = diffText(ws.cwd, base);
    for (const rel of untrackedPaths(ws.cwd)) {
      if (fileKind(rel) !== 'text') continue;
      try { const t = readFileSync(path.join(ws.cwd, rel), 'utf8'); if (t.length < 60_000) diff += `\n--- /dev/null\n+++ b/${rel}\n` + t.split('\n').map((l) => '+' + l).join('\n') + '\n'; } catch { /* skip */ }
    }
    if (diff.length > 150_000) { diff = diff.slice(0, 150_000); truncated = true; }
  }
  if (evidence?.merged && !files.length && evidence.files) {
    files = evidence.files.map((p) => ({ path:p, kind:fileKind(p), bytes:null }));
  }
  const approvals = (await list<RawApproval>(ctx, `/companies/${ctx.companyId}/approvals`, 'approvals')).filter((a) => a.payload?.kind === 'studio-l2-merge' && a.payload.issueId === issue.id);
  const latest = approvals.sort((a, b) => ((a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1))[0];
  const card = latest ? toCard(latest, new Map([[issue.id, row.identifier]])) : null;
  const merged = !!evidence?.merged || !!ws?.branchName && isMerged(project.repo, base, ws.branchName);
  const commits = evidence?.head ? [evidence.head] : ws?.branchName && exists ? realGit(ws.cwd, ['log','-5','--format=%h %s',base + '..HEAD']).split('\n').filter(Boolean) : [];
  return { evidence, commits, task: row, description: issue.description ?? '', comments, workspace: ws ? { cwd: ws.cwd, branch: ws.branchName || project.baseBranch, base, exists } : null, files, diff, diffTruncated: truncated, card, merged, steps: flowSteps(row, issue, card, merged, evidence?.checks) };
}

/** Present the actual checks for a specific change when available. */
export function flowSteps(row: TaskRow, issue: RawIssue, card: CtoCard | null, merged: boolean, checks?: NonNullable<TaskDetail["evidence"]>["checks"]): FlowStep[] {
  const st = issueGateState(issue as never);
  const working = issue.status === 'in_progress' || issue.status === 'todo' || issue.status === 'blocked';
  const steps: FlowStep[] = [];
  steps.push({ key: 'work', label: `Work (${row.agent ?? 'agent'})`, state: working ? (issue.status === 'blocked' ? 'blocked' : 'current') : 'done', note: issue.status });
  if (checks) {
    steps.push({ key: 'gate', label: 'QA + security check', state: checks.test ? 'done' : 'current' });
    steps.push({ key: 'review', label: 'Independent review', state: checks.review ? 'done' : checks.test ? 'current' : 'todo' });
    if (checks.cto || row.level === 'L2') steps.push({ key: 'cto', label: 'CTO Agent review', state: checks.cto ? 'done' : checks.review ? 'current' : 'todo' });
    steps.push({ key: 'merge', label: 'Merged into base', state: merged ? 'done' : 'todo' });
    return steps;
  }
  if (row.reviewer) steps.push({ key: 'review', label: `Cross-review (${row.reviewer})`, state: working ? 'todo' : st.crossReview === 'approved' ? 'done' : st.crossReview === 'changes_requested' ? 'blocked' : 'current', note: st.crossReview });
  steps.push({ key: 'gate', label: 'QA + security check', state: merged ? 'done' : st.finished ? 'current' : 'todo', note: st.finished ? 'Automatic verification' : '' });
  if (row.level === 'L2' || card) steps.push({ key: 'cto', label: 'CTO Agent review', state: card?.status === 'approved' || merged ? 'done' : card?.status === 'rejected' ? 'blocked' : card ? 'current' : 'todo', note: card ? card.status : 'Internal decision' });
  steps.push({ key: 'merge', label: 'Merged into base', state: merged ? 'done' : 'todo' });
  return steps;
}

// ---------------------------------------------------------------- org
export async function orgView(ctx: FeatureCtx, projectId: string | null) {
  const project = getProject(ctx, projectId); if (!project) return { project: null, departments: [] };
  const { agents } = await projectScope(ctx, project);
  const routes = routesFor(ctx.studio, ctx.accounts, project);
  const phase = Math.max(1, stateOf(instance(ctx.vars, project)).phase);
  const on = new Set(Object.entries(routes).filter(([,t]) => isActive(t,phase)).map(([k]) => k));
  return {
    project: project.id,
    departments: ctx.studio.departments.map((d) => {
      const r = resolveAccount(ctx.studio, ctx.accounts, project, d);
      return {
        id: d.id, name: d.name, enabled: on.has(d.id), adapter: adapters[r?.account.provider ?? ''] ?? d.adapter, model: routes[d.id]?.model ?? d.model ?? null, account: r?.id ?? null,
        budgetMonthlyUsd: d.budgetMonthlyUsd, maxConcurrent: d.maxConcurrent, skills: d.skills.length, reviewers: d.reviewers, writeScopes: d.writeScopes,
        roles: d.roles.map((role) => { const a = agents.find((x) => x.metadata?.studio?.department === d.id && x.metadata.studio.role === role.id); return { id: role.id, title: role.title, reportsTo: role.reportsTo ?? null, agentId: a?.id ?? null, status: a?.status ?? (on.has(d.id) ? 'not seeded' : 'off') }; }),
      };
    }),
  };
}

// ---------------------------------------------------------------- forecast
export async function forecastView(ctx: FeatureCtx, projectId: string | null) {
  const project = getProject(ctx, projectId); if (!project) return null;
  const { agents, issues } = await projectScope(ctx, project);
  const v = forecastFromIssues(ctx.studio, issues, agents as AgentDept[]);
  return {
    project: project.id, now: ctx.now.toISOString(), etaAt: at(ctx.now, v.forecast.totalHours).toISOString(), totalHours: v.forecast.totalHours,
    criticalPath: v.forecast.criticalPath, warnings: v.forecast.warnings, burn: v.burn, open: v.open, done: v.done, historyEstimates: v.historyEstimates,
    tasks: v.forecast.tasks.map((t) => { const r = v.rows.find((x) => x.id === t.id); return { ...t, title: r?.title ?? t.id, status: r?.status ?? 'todo', startAt: at(ctx.now, t.startHour).toISOString(), endAt: at(ctx.now, t.endHour).toISOString() }; }),
    velocity: Object.entries(v.velocity).filter(([, row]) => Object.values(row).some((x) => x.source === 'history')).map(([department, row]) => ({ department, ...row })),
  };
}

// ---------------------------------------------------------------- security
export async function securityView(ctx: FeatureCtx) {
  const lockFile = path.join(ctx.aiStudio, 'skills', 'SKILLS-LOCK.yaml');
  const lock = existsSync(lockFile) ? (parse(readFileSync(lockFile, 'utf8')) as { skills?: { department: string; skill: string; source: string; scan: string; findings: number; license?: string }[] }).skills ?? [] : [];
  const byScan: Record<string, number> = {};
  for (const s of lock) byScan[s.scan] = (byScan[s.scan] ?? 0) + 1;
  const audit = auditStatus(auditFile(ctx.vars.DATA, ctx.studio.company.name));
  const backups = listBackups(studioDirs(ctx.vars.DATA).backups, ctx.now);
  let health: { databaseBackup?: { status?: string; latestBackup?: { ageHours?: number } | null } } = {};
  try { health = await ctx.api.request('GET', '/health'); } catch { /* ignore */ }
  const keys = ['master.key', 'decision-signing.key'].map((n) => ({ name: n, present: existsSync(path.join(ctx.instanceDir, 'secrets', n)) }));
  return {
    skills: { total: lock.length, byScan, review: lock.filter((s) => s.scan === 'review' || s.scan === 'block').map((s) => ({ department: s.department, skill: s.skill, source: s.source, findings: s.findings })) },
    audit: { entries: audit.entries, ok: audit.verdict.ok, reason: audit.verdict.reason ?? null, lastAt: audit.lastAt },
    backups: { count: backups.length, latest: backups[0] ?? null },
    paperclipDb: health.databaseBackup ?? null, keys,
  };
}

/** Scan the tracked files of a project repo for secrets. Reports rule and location only, never the value. */
export function scanProjectSecrets(project: ProjectConfig): { scanned: number; findings: { rule: string; file: string; line: number; redacted: string }[] } {
  // A watched (read-only) folder may not be a git repo; never let `git ls-files` climb to an enclosing repo.
  if (!existsSync(path.join(project.repo, '.git'))) return { scanned: 0, findings: [] };
  const files = realGit(project.repo, ['ls-files']).split('\n').filter(Boolean).slice(0, 3000);
  const findings: { rule: string; file: string; line: number; redacted: string }[] = []; let scanned = 0;
  for (const f of files) {
    try { const abs = path.join(project.repo, f); if (statSync(abs).size > 1_000_000) continue; scanned++; for (const x of scanSecrets(f, readFileSync(abs, 'utf8'))) findings.push({ rule: x.rule, file: x.file, line: x.line, redacted: x.redacted }); } catch { /* binary or unreadable */ }
  }
  return { scanned, findings: findings.slice(0, 100) };
}

// ---------------------------------------------------------------- skills
export function skillsView(ctx: FeatureCtx) {
  const lockFile = path.join(ctx.aiStudio, 'skills', 'SKILLS-LOCK.yaml');
  const lock = existsSync(lockFile) ? (parse(readFileSync(lockFile, 'utf8')) as { skills?: { department: string; skill: string; source: string; commit: string | null; license?: string; scan: string; findings: number; files: number }[] }).skills ?? [] : [];
  return { departments: ctx.studio.departments.map((d) => ({ id: d.id, name: d.name, skills: d.skills.map((s) => { const l = lock.find((x) => x.department === d.id && x.skill === s); return { name: s, source: l?.source ?? '?', license: l?.license ?? '?', scan: l?.scan ?? 'missing', findings: l?.findings ?? 0, commit: l?.commit?.slice(0, 8) ?? null }; }) })) };
}

// ---------------------------------------------------------------- costs
export async function costsView(ctx: FeatureCtx) {
  const summary = await ctx.api.request<Record<string, number>>('GET', `/companies/${ctx.companyId}/costs/summary`).catch(() => ({} as Record<string, number>));
  const byAgent = await list<{ agentId: string; agentName: string; costCents: number; inputTokens: number; outputTokens: number; apiRunCount: number; subscriptionRunCount: number }>(ctx, `/companies/${ctx.companyId}/costs/by-agent`);
  const agents = new Map((await list<RawAgent>(ctx, `/companies/${ctx.companyId}/agents`, 'agents')).map((a) => [a.id, a]));
  const dept = new Map<string, { costCents: number; runs: number; subRuns: number; tokens: number }>();
  for (const r of byAgent) {
    const d = agents.get(r.agentId)?.metadata?.studio?.department ?? '?';
    const x = dept.get(d) ?? { costCents: 0, runs: 0, subRuns: 0, tokens: 0 };
    dept.set(d, { costCents: x.costCents + r.costCents, runs: x.runs + r.apiRunCount, subRuns: x.subRuns + r.subscriptionRunCount, tokens: x.tokens + r.inputTokens + r.outputTokens });
  }
  return {
    spendCents: summary.spendCents ?? 0, budgetCents: summary.budgetCents ?? 0, events: summary.eventCount ?? 0,
    departments: ctx.studio.departments.map((d) => { const x = dept.get(d.id) ?? { costCents: 0, runs: 0, subRuns: 0, tokens: 0 }; return { id: d.id, name: d.name, budgetUsd: d.budgetMonthlyUsd, spendUsd: x.costCents / 100, apiRuns: x.runs, subscriptionRuns: x.subRuns, tokens: x.tokens, percent: d.budgetMonthlyUsd ? Math.round((x.costCents / 100 / d.budgetMonthlyUsd) * 100) : 0 }; }),
    note: 'Subscription runs cost no per-token money; they use up the plan\'s quota instead. API runs are priced in USD.',
  };
}

// ---------------------------------------------------------------- usage per account / project
export async function usageView(ctx: FeatureCtx, projectId?: string) {
  const byAgent = await list<{ agentId: string; costCents: number; inputTokens: number; outputTokens: number; apiRunCount: number; subscriptionRunCount: number }>(ctx, `/companies/${ctx.companyId}/costs/by-agent`);
  const agents = new Map((await list<RawAgent>(ctx, `/companies/${ctx.companyId}/agents`, 'agents')).map((a) => [a.id, a]));
  const zero = () => ({ tokensIn: 0, tokensOut: 0, costUsd: 0, apiRuns: 0, subRuns: 0, agents: 0 });
  const acc = new Map<string, ReturnType<typeof zero>>(); const proj = new Map<string, ReturnType<typeof zero>>();
  const add = (m: Map<string, ReturnType<typeof zero>>, k: string, r: (typeof byAgent)[number]) => { const x = m.get(k) ?? zero(); x.tokensIn += r.inputTokens; x.tokensOut += r.outputTokens; x.costUsd += r.costCents / 100; x.apiRuns += r.apiRunCount; x.subRuns += r.subscriptionRunCount; x.agents += 1; m.set(k, x); };
  for (const r of byAgent) { const s = agents.get(r.agentId)?.metadata?.studio; if (projectId && s?.project !== projectId) continue; add(acc, s?.account?.id ?? '?', r); add(proj, s?.project ?? '?', r); }
  const summary = await ctx.api.request<Record<string, number>>('GET', `/companies/${ctx.companyId}/costs/summary`).catch(() => ({} as Record<string, number>));
  return {
    company: { spendUsd: (summary.spendCents ?? 0) / 100, budgetUsd: (summary.budgetCents ?? 0) / 100 },
    accounts: Object.entries(ctx.accounts.accounts).map(([id, a]) => {
      const u = acc.get(id) ?? zero(); const lim = a.limits ?? {}; const tokens = u.tokensIn + u.tokensOut;
      return { id, provider: a.provider, kind: a.kind, label: a.label, ...u, tokens, limits: lim,
        percentBudget: lim.monthlyBudgetUsd ? Math.round((u.costUsd / lim.monthlyBudgetUsd) * 100) : null,
        percentTokens: lim.monthlyTokens ? Math.round((tokens / lim.monthlyTokens) * 100) : null };
    }),
    projects: ctx.projects.filter((p) => !projectId || p.id === projectId).map((p) => { const u = proj.get(p.id) ?? zero(); return { id: p.id, name: p.name, ...u, tokens: u.tokensIn + u.tokensOut }; }),
    note: 'API-key accounts are priced per token in USD. Subscription accounts cost no per-token money: they consume the plan quota, which only the provider knows, so the limits shown are the soft limits you set on the account.',
  };
}

// ---------------------------------------------------------------- projects
export async function projectsView(ctx: FeatureCtx) {
  const [all, pcs, routines, issues] = await Promise.all([
    list<RawAgent>(ctx, `/companies/${ctx.companyId}/agents`, 'agents'),
    list<{ id: string; name: string }>(ctx, `/companies/${ctx.companyId}/projects`, 'projects'),
    list<{ title: string; status?: string }>(ctx, `/companies/${ctx.companyId}/routines`, 'routines'),
    list<RawIssue>(ctx, `/companies/${ctx.companyId}/issues?limit=500`, 'issues'),
  ]);
  return ctx.projects.map((p) => {
    const pc = pcs.find((x) => x.name === p.name);
    const wt = worktreeDirOf(p, ctx.vars);
    const repoOk = existsSync(path.join(p.repo, '.git'));
    const rs = routines.filter((r) => r.title.startsWith(`[${p.id}] `));
    return {
      id: p.id, name: p.name, repo: p.repo, engine: p.engine, profile: p.profile, test: p.test.command,
      mode: p.mode, access: p.access, baseBranch: p.baseBranch, worktreeDir: wt, pathProblems: checkProject(p, ctx.studio, ctx.vars),
      repoReady: repoOk, mainClean: repoOk ? (() => { try { return isClean(p.repo); } catch { return false; } })() : false, paperclipProject: !!pc,
      agents: all.filter((a) => a.metadata?.studio?.project === p.id && a.status !== 'terminated').length,
      routines: rs.length, routinesActive: rs.filter((r) => r.status === 'active').length,
      openTasks: pc ? issues.filter((i) => i.projectId === pc.id && ['todo', 'in_progress', 'in_review', 'blocked'].includes(i.status)).length : 0,
      worktrees: existsSync(wt) ? readdirSync(wt).length : 0,
    };
  });
}

// ---------------------------------------------------------------- ops (host jobs)
export function hostJobsStatus(dataDir: string): { passphraseStored: boolean; tasks: { name: string; installed: boolean; next: string | null }[] } {
  const passphraseStored = existsSync(path.join(studioDirs(dataDir).secrets, 'backup-passphrase.dpapi'));
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "foreach($n in 'AIStudio-Backup','AIStudio-AuditExport'){ $t=Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue; if($t){ $i=Get-ScheduledTaskInfo -TaskName $n; \"$n|1|$($i.NextRunTime)\" } else { \"$n|0|\" } }"], { encoding: 'utf8', timeout: 20_000 });
  const rows = (ps.stdout ?? '').split(/\r?\n/).filter(Boolean).map((l) => l.split('|'));
  return { passphraseStored, tasks: ['AIStudio-Backup', 'AIStudio-AuditExport'].map((name) => { const r = rows.find((x) => x[0] === name); return { name, installed: r?.[1] === '1', next: r?.[2] || null }; }) };
}

// ---------------------------------------------------------------- agent history
export interface AgentHistory {
  agent: { id: string; role: string; department: string; status: string };
  now: { identifier: string; title: string; status: string; since?: string }[];
  history: { at: string; identifier?: string; title?: string; status: string; error?: string }[];
  next: { id: string; title: string; ready: boolean; waitingFor: string[] }[];
}

/** What one agent is doing now, what it did (its recent runs) and what is queued next for its department. */
export async function agentHistory(ctx: FeatureCtx, projectId: string | null, agentId: string): Promise<AgentHistory> {
  const project = getProject(ctx, projectId); if (!project) throw new Error('unknown project');
  const { agents, issues } = await projectScope(ctx, project);
  const a = agents.find((x) => x.id === agentId); if (!a) throw new Error('unknown agent');
  const dept = String((a.metadata as { studio?: { department?: string } } | undefined)?.studio?.department ?? '');
  const byId = new Map(issues.map((i) => [i.id, i]));
  const mine = issues.filter((i) => (i as { assigneeAgentId?: string | null }).assigneeAgentId === agentId && !['done', 'cancelled'].includes(String(i.status)));
  const now = mine.map((i) => ({ identifier: String((i as { identifier?: string }).identifier ?? ''), title: String((i as { title?: string }).title ?? ''), status: String(i.status), since: i.updatedAt }));
  const runs = await list<{ agentId: string; status: string; createdAt: string; error?: string | null; issueId?: string | null }>(ctx, `/companies/${ctx.companyId}/heartbeat-runs?limit=300`, 'runs');
  const history = runs.filter((r) => r.agentId === agentId).sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1)).slice(0, 25).map((r) => {
    const iss = r.issueId ? byId.get(r.issueId) as { identifier?: string; title?: string } | undefined : undefined;
    return { at: r.createdAt, identifier: iss?.identifier, title: iss?.title, status: r.status, error: r.error ? String(r.error).slice(0, 240) : undefined };
  });
  let next: AgentHistory['next'] = [];
  try {
    const st = stateOf(instance(ctx.vars, project));
    const items = (await import('../agency/planner.js')).loadItems(project.repo);
    const done = (id: string) => !!st.tasks[st.issued[id] ?? '']?.merged;
    next = items.filter((it) => it.department === dept && !st.issued[it.id] && !done(it.id)).slice(0, 8)
      .map((it) => { const waitingFor = it.after.filter((d) => !done(d)); return { id: it.id, title: it.title.slice(0, 90), ready: waitingFor.length === 0, waitingFor }; });
  } catch { /* backlog unreadable: show nothing */ }
  return { agent: { id: a.id, role: String((a.metadata as { studio?: { role?: string } } | undefined)?.studio?.role ?? a.name), department: dept, status: String(a.status) }, now, history, next };
}
