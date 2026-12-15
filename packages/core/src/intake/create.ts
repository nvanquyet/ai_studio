import type { ApprovalRules } from '../classifier.js';
import type { ProjectConfig, StudioConfig } from '../config.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';
import { ensureLabels } from '../paperclip/labels.js';
import { buildIssue, uniqueTitle, type AgentRef } from './policy.js';
import { recordChange } from '../ops/changeReport.js';

export interface NewTask { department: string; title: string; description?: string; labels?: string[]; priority?: 'low' | 'medium' | 'high' | 'critical'; plainTitle?: boolean }

export interface TaskCreated {
  created: boolean; id?: string; identifier?: string;
  level: 'L0' | 'L1' | 'L2'; reasons: string[]; assignee: string; reviewer: string | null; stages: string[]; warnings: string[];
}

interface RawAgent { id: string; name: string; status?: string; lifecycleError?: string | null; metadata?: { studio?: { department?: string; role?: string; project?: string; provider?: string | null; account?: { id?: string } } } }

/**
 * The single door for new work (CLI `pnpm intake` and the console's "New task"): picks the assignee (department lead), a reviewer from another
 * provider when possible, adds the CTO approval stage when labels/budget make the task L2, and creates the issue with a unique title.
 * dryRun returns the plan without creating anything. Throws Error with a readable message when the request cannot be placed.
 */
export async function createIntakeIssue(api: PaperclipApi, studio: StudioConfig, rules: ApprovalRules, project: ProjectConfig, req: NewTask, opts: { dryRun?: boolean; company?: string; report?: { dataDir: string; actor: string } } = {}): Promise<TaskCreated> {
  if (!studio.departments.some((d) => d.id === req.department)) throw new Error(`unknown department "${req.department}"`);
  if (!req.title.trim()) throw new Error('title is required');
  if (project.access === 'read-only') throw new Error(`project "${project.id}" is read-only: no tasks can be created for it`);
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === (opts.company ?? studio.company.name));
  if (!company) throw new Error(`company "${opts.company ?? studio.company.name}" not found`);
  const raw = asList<RawAgent>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
  const leadRole = new Map(studio.departments.map((d) => [d.id, d.roles[0]!.id]));
  const refs: AgentRef[] = raw
    .filter((a) => a.metadata?.studio?.department && a.metadata.studio.project === project.id && a.status !== 'terminated' && a.status !== 'paused')
    .map((a) => ({ id: a.id, department: a.metadata!.studio!.department!, provider: a.metadata!.studio!.provider ?? null, isLead: a.metadata!.studio!.role === leadRole.get(a.metadata!.studio!.department!) }));
  const assignee = refs.find((a) => a.department === req.department && a.isLead) ?? refs.find((a) => a.department === req.department);
  if (!assignee) {
    // Say WHY: agents that exist but are paused usually failed Paperclip's login check (no account / API key on this machine).
    const paused = raw.filter((a) => a.metadata?.studio?.project === project.id && a.metadata.studio.department === req.department && a.status === 'paused');
    if (paused.length === 0) throw new Error(`no active agent in department "${req.department}" for project "${project.id}" (seed the project first)`);
    const err = paused.map((a) => a.lifecycleError).find(Boolean);
    const acc = paused.map((a) => a.metadata?.studio?.account?.id).find(Boolean);
    throw new Error(`every agent in department "${req.department}" for project "${project.id}" is paused (${paused.length})${err ? `: ${err}` : ''}${acc ? ` Sign in account "${acc}" (pnpm accounts login ${acc}) or give it an API key, then resume the agents.` : ''}`);
  }
  const pcProject = asList<{ id: string; name: string }>(await api.request('GET', `/companies/${company.id}/projects`), 'projects').find((p) => p.name === project.name);
  if (!pcProject) throw new Error(`Paperclip project "${project.name}" is missing (set the project up first)`);

  const result = buildIssue(studio, rules, {
    title: req.plainTitle ? req.title : uniqueTitle(req.title), description: req.description ?? '', department: req.department,
    labels: (req.labels ?? []).map((l) => l.trim()).filter(Boolean), assignee, priority: req.priority,
  }, refs, pcProject.id);
  const name = (id: string | undefined) => raw.find((a) => a.id === id)?.name ?? null;
  const out: TaskCreated = { created: false, level: result.level, reasons: result.reasons, assignee: name(assignee.id) ?? assignee.id, reviewer: name(result.reviewer?.id), stages: result.payload.executionPolicy?.stages.map((s) => s.type) ?? [], warnings: result.warnings };
  if (opts.dryRun) return out;
  const { labels, ...body } = result.payload;
  const labelIds = await ensureLabels(api, company.id, labels ?? []);
  const issue = await api.request<{ id: string; identifier?: string }>('POST', `/companies/${company.id}/issues`, { ...body, ...(labelIds.length ? { labelIds } : {}) });
  if (opts.report) recordChange(opts.report.dataDir, project.id, { at: new Date(), area: 'task', actor: opts.report.actor, action: `new task ${issue.identifier ?? issue.id}: ${req.title}`, details: [`level ${out.level}${out.reasons.length ? ' (' + out.reasons.join('; ') + ')' : ''}`, `assignee: ${out.assignee}; reviewer: ${out.reviewer ?? 'none'}`, ...(req.labels?.length ? [`labels: ${req.labels.join(', ')}`] : [])], design: out.level === 'L2' ? { status: 'deviates', note: 'touches design areas: the CTO will get one approval card at merge' } : { status: 'matches', note: 'within the approved design' } });
  return { ...out, created: true, id: issue.id, identifier: issue.identifier };
}
