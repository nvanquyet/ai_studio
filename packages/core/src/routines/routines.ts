import { z } from 'zod';
import type { ProjectConfig, StudioConfig } from '../config.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';

const id = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
const target = z.object({ department: id, role: id });

export const routineDefSchema = z.object({
  id,
  title: z.string().min(3).max(120),
  /** Agent that runs it. If its department is off in the project's profile, `fallback` is used; if that is off too the routine is skipped. */
  department: id,
  role: id,
  fallback: target.optional(),
  /** 5-field cron in the catalog's timezone. Omit for a routine the CTO or an agent starts by hand. */
  cron: z.string().min(9).max(100).optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  /** What the agent must do. Plain text, becomes the routine description. */
  prompt: z.string().min(20),
});
export type RoutineDef = z.infer<typeof routineDefSchema>;

export const routinesSchema = z.object({
  version: z.literal(1),
  timezone: z.string().min(1),
  /** Appended to every routine: the rules all scheduled work follows. */
  standingRules: z.string().default(''),
  routines: z.array(routineDefSchema).min(1),
}).superRefine((c, ctx) => {
  const seen = new Set<string>();
  for (const [i, r] of c.routines.entries()) {
    if (seen.has(r.id)) ctx.addIssue({ code: 'custom', path: ['routines', i, 'id'], message: `duplicate routine id "${r.id}"` });
    seen.add(r.id);
    if (r.cron && r.cron.trim().split(/\s+/).length !== 5) ctx.addIssue({ code: 'custom', path: ['routines', i, 'cron'], message: 'cron must have 5 fields' });
  }
});
export type RoutinesConfig = z.infer<typeof routinesSchema>;

/** Every department and role named by a routine must exist in the studio config. Returns readable problems. */
export function validateRoutines(c: RoutinesConfig, studio: StudioConfig): string[] {
  const problems: string[] = [];
  const has = (t: { department: string; role: string }) => studio.departments.find((d) => d.id === t.department)?.roles.some((r) => r.id === t.role) ?? false;
  for (const r of c.routines) {
    if (!has(r)) problems.push(`routine "${r.id}": ${r.department}/${r.role} is not in studio.yaml`);
    if (r.fallback && !has(r.fallback)) problems.push(`routine "${r.id}": fallback ${r.fallback.department}/${r.fallback.role} is not in studio.yaml`);
  }
  return problems;
}

export interface RoutineAgentRef { id: string; name: string; metadata?: { studio?: { project?: string; department?: string; role?: string } } | null }

export interface RoutinePlanItem {
  def: RoutineDef;
  title: string;
  description: string;
  assignee: { agentId: string; department: string; role: string } | null;
  /** why this routine is not created (department off in profile, agent missing) */
  skipped: string | null;
}

/** Title Paperclip shows and that we match on for idempotency. */
export const routineTitle = (project: ProjectConfig, def: RoutineDef) => `[${project.id}] ${def.title}`;

export function routineDescription(project: ProjectConfig, def: RoutineDef, c: RoutinesConfig): string {
  return [def.prompt.trim(), `Project: ${project.name} (${project.id}). Repo: ${project.repo}`, c.standingRules.trim()].filter((p) => p !== '').join('\n\n');
}

/** Decide, per routine, which agent of THIS project runs it. Pure. */
export function planRoutines(c: RoutinesConfig, studio: StudioConfig, project: ProjectConfig, agents: readonly RoutineAgentRef[]): RoutinePlanItem[] {
  const on = new Set(studio.profiles[project.profile] ?? []);
  const mine = agents.filter((a) => a.metadata?.studio?.project === project.id);
  const find = (t: { department: string; role: string }) => mine.find((a) => a.metadata?.studio?.department === t.department && a.metadata?.studio?.role === t.role);
  return c.routines.map((def) => {
    const base = { def, title: routineTitle(project, def), description: routineDescription(project, def, c) };
    const choices = [{ department: def.department, role: def.role }, ...(def.fallback ? [def.fallback] : [])];
    for (const t of choices) {
      if (!on.has(t.department)) continue;
      const a = find(t);
      if (a) return { ...base, assignee: { agentId: a.id, ...t }, skipped: null };
      return { ...base, assignee: null, skipped: `agent ${t.department}/${t.role} is not seeded for project ${project.id} (run seed first)` };
    }
    return { ...base, assignee: null, skipped: `no department for it in profile "${project.profile}"` };
  });
}

interface RoutineRow { id: string; title: string; status?: string; description?: string | null; assigneeAgentId?: string | null; triggers?: TriggerRow[] }
interface TriggerRow { id: string; kind: string; cronExpression?: string | null; timezone?: string | null; enabled?: boolean }

export interface RoutineSeedReport { created: string[]; updated: string[]; unchanged: string[]; skipped: { title: string; why: string }[] }

export interface RoutineApplyOptions {
  dryRun?: boolean;
  /** Create new routines active. Default false: they are created paused, because every run spends subscription or API quota. */
  enable?: boolean;
  log?: (line: string) => void;
}

/**
 * Create or update the project's routines in Paperclip. Idempotent by title. Existing routines keep their status (pause/resume is
 * the CTO's call); only the definition (assignee, description, schedule) is kept in line with config.
 */
export async function applyRoutines(api: PaperclipApi, companyId: string, projectPaperclipId: string, c: RoutinesConfig, items: readonly RoutinePlanItem[], opts: RoutineApplyOptions = {}): Promise<RoutineSeedReport> {
  const rep: RoutineSeedReport = { created: [], updated: [], unchanged: [], skipped: [] };
  const existing = asList<RoutineRow>(await api.request('GET', `/companies/${companyId}/routines`), 'routines');
  for (const it of items) {
    if (!it.assignee) { rep.skipped.push({ title: it.title, why: it.skipped ?? 'no assignee' }); continue; }
    const row = existing.find((r) => r.title === it.title);
    if (!row) {
      if (!opts.dryRun) {
        const made = await api.request<RoutineRow>('POST', `/companies/${companyId}/routines`, {
          projectId: projectPaperclipId, title: it.title, description: it.description, assigneeAgentId: it.assignee.agentId,
          priority: it.def.priority, status: opts.enable ? 'active' : 'paused',
        });
        if (it.def.cron) await api.request('POST', `/routines/${made.id}/triggers`, { kind: 'schedule', cronExpression: it.def.cron, timezone: c.timezone, label: it.def.id });
      }
      rep.created.push(it.title);
      continue;
    }
    const full = await api.request<RoutineRow>('GET', `/routines/${row.id}`);
    const drift = (full.description ?? '') !== it.description || full.assigneeAgentId !== it.assignee.agentId;
    const trig = (full.triggers ?? []).find((t) => t.kind === 'schedule');
    const cronDrift = it.def.cron ? !trig || trig.cronExpression !== it.def.cron || trig.timezone !== c.timezone : false;
    if (!drift && !cronDrift) { rep.unchanged.push(it.title); continue; }
    if (!opts.dryRun) {
      if (drift) await api.request('PATCH', `/routines/${row.id}`, { description: it.description, assigneeAgentId: it.assignee.agentId, priority: it.def.priority });
      if (cronDrift && it.def.cron) {
        if (trig) await api.request('PATCH', `/routine-triggers/${trig.id}`, { cronExpression: it.def.cron, timezone: c.timezone });
        else await api.request('POST', `/routines/${row.id}/triggers`, { kind: 'schedule', cronExpression: it.def.cron, timezone: c.timezone, label: it.def.id });
      }
    }
    rep.updated.push(it.title);
  }
  return rep;
}

/** Look up the company, Paperclip project and the project's agents, then create/update its routines. Shared by `pnpm seed-routines` and the console. */
export async function seedProjectRoutines(api: PaperclipApi, studio: StudioConfig, c: RoutinesConfig, project: ProjectConfig, opts: RoutineApplyOptions = {}): Promise<RoutineSeedReport> {
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((x) => x.name === studio.company.name);
  if (!company) throw new Error(`company "${studio.company.name}" not found; run seed first`);
  const pc = asList<{ id: string; name: string }>(await api.request('GET', `/companies/${company.id}/projects`), 'projects').find((p) => p.name === project.name);
  if (!pc) throw new Error(`Paperclip project "${project.name}" not found; set the project up first`);
  const agents = asList<RoutineAgentRef>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
  return applyRoutines(api, company.id, pc.id, c, planRoutines(c, studio, project, agents), opts);
}
