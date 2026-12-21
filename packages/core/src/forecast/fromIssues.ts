import type { StudioConfig } from '../config.js';
import { buildVelocity, forecast, progressOf, type Burn, type DoneTask, type Forecast, type PlanTask, type Size, type VelocityTable } from './forecast.js';

export interface IssueRow { id: string; identifier?: string; title: string; status: string; assigneeAgentId?: string | null; labels?: { name: string }[]; blockedBy?: { id?: string; identifier?: string }[]; startedAt?: string | null; completedAt?: string | null }
export interface AgentDept { id: string; metadata?: { studio?: { department?: string; project?: string } } | null }

/** One task as the console's timeline shows it. */
export interface GanttRow { id: string; title: string; department: string; status: string }
export interface ForecastView { forecast: Forecast; rows: GanttRow[]; velocity: VelocityTable; burn: Burn; open: number; done: number; historyEstimates: number }

const sizeOf = (i: IssueRow): Size => { const l = (i.labels ?? []).map((x) => x.name.toLowerCase()).find((n) => /^size-[sml]$/.test(n)); return (l ? l.slice(-1).toUpperCase() : 'M') as Size; };

/**
 * Pure: turn Paperclip issues into the forecast. Size comes from a label size-s|m|l (default M), the department from the assigned agent,
 * dependencies from blockedBy. Velocity = median hours of finished issues per department and size (defaults until 3 samples).
 */
export function forecastFromIssues(studio: StudioConfig, issues: readonly IssueRow[], agents: readonly AgentDept[]): ForecastView {
  const dept = new Map(agents.map((a) => [a.id, a.metadata?.studio?.department]));
  const live = issues.filter((i) => i.status !== 'cancelled');
  const idOf = new Map(live.map((i) => [i.id, i.identifier ?? i.id]));
  const done: DoneTask[] = []; const plan: (PlanTask & { done: boolean })[] = []; const rows: GanttRow[] = [];
  for (const i of live) {
    const d = i.assigneeAgentId ? dept.get(i.assigneeAgentId) : undefined; if (!d) continue;
    const id = i.identifier ?? i.id; const isDone = i.status === 'done';
    if (isDone && i.startedAt && i.completedAt) done.push({ department: d, size: sizeOf(i), hours: (Date.parse(i.completedAt) - Date.parse(i.startedAt)) / 3_600_000 });
    plan.push({ id, department: d, size: sizeOf(i), done: isDone, progress: i.status === 'in_review' ? 0.8 : i.status === 'in_progress' ? 0.3 : 0, dependsOn: (i.blockedBy ?? []).map((b) => b.identifier ?? idOf.get(b.id ?? '') ?? '').filter(Boolean) });
    rows.push({ id, title: i.title, department: d, status: i.status });
  }
  const velocity = buildVelocity(done, studio.departments.map((d) => d.id));
  const known = new Set(plan.map((t) => t.id));
  const open = plan.filter((t) => !t.done).map(({ done: _d, ...t }) => ({ ...t, dependsOn: t.dependsOn.filter((x) => known.has(x) && !plan.find((p) => p.id === x)!.done) }));
  const f = forecast(open, velocity, Object.fromEntries(studio.departments.map((d) => [d.id, d.maxConcurrent])));
  return { forecast: f, rows, velocity, burn: progressOf(plan, velocity), open: open.length, done: plan.length - open.length, historyEstimates: Object.values(velocity).flatMap((v) => Object.values(v)).filter((v) => v.source === 'history').length };
}
