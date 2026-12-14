/**
 * Forecast: how long will the remaining work take, and when is each task expected to start and finish?
 * Pure and deterministic (no clock, no I/O). See docs/decisions/004-forecast.md for the rules and a worked example.
 */
export type Size = 'S' | 'M' | 'L';
export const SIZES: readonly Size[] = ['S', 'M', 'L'];

/** Fallback working hours per size when a department has too little history. Wall-clock hours of agent time, not human hours. */
export const DEFAULT_HOURS: Record<Size, number> = { S: 1, M: 4, L: 12 };

export interface DoneTask { department: string; size: Size; hours: number }

export interface Velocity { hours: number; samples: number; source: 'history' | 'default' }
export type VelocityTable = Record<string, Record<Size, Velocity>>;

export const MIN_SAMPLES = 3;

export function median(xs: readonly number[]): number {
  if (xs.length === 0) throw new Error('median of empty list');
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Typical hours per (department, size): the median of completed tasks when there are at least MIN_SAMPLES of them, otherwise the default.
 * The median (not the mean) so one task that stalled for a day does not distort every later estimate.
 */
export function buildVelocity(done: readonly DoneTask[], departments: readonly string[], defaults: Record<Size, number> = DEFAULT_HOURS, minSamples = MIN_SAMPLES): VelocityTable {
  const table: VelocityTable = {};
  for (const d of departments) {
    table[d] = {} as Record<Size, Velocity>;
    for (const size of SIZES) {
      const xs = done.filter((t) => t.department === d && t.size === size && t.hours > 0).map((t) => t.hours);
      table[d]![size] = xs.length >= minSamples
        ? { hours: median(xs), samples: xs.length, source: 'history' }
        : { hours: defaults[size], samples: xs.length, source: 'default' };
    }
  }
  return table;
}

export interface PlanTask {
  id: string;
  department: string;
  size: Size;
  dependsOn: readonly string[];
  /** 0-1 share of the work already done (task in progress). Default 0. */
  progress?: number;
  /** Larger runs earlier when several tasks compete for a department slot, after critical-path priority. */
  priority?: number;
}

export interface ScheduledTask {
  id: string;
  department: string;
  startHour: number;
  endHour: number;
  /** on the longest dependency chain to the end of the project */
  critical: boolean;
}

export interface Forecast {
  tasks: ScheduledTask[];
  /** hours from now until the last task finishes */
  totalHours: number;
  criticalPath: string[];
  /** tasks whose department has no capacity configured */
  warnings: string[];
}

/**
 * Schedule tasks by list scheduling: at every moment a task whose dependencies are done takes a free slot of its department
 * (capacity = department maxConcurrent). Among tasks competing for a slot, the one with the longest chain of work behind it goes first
 * (critical path), then higher priority, then id for determinism. Throws on an unknown dependency or a cycle.
 */
export function forecast(tasks: readonly PlanTask[], velocity: VelocityTable, capacity: Record<string, number>): Forecast {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const warnings: string[] = [];
  for (const t of tasks) for (const d of t.dependsOn) if (!byId.has(d)) throw new Error(`task "${t.id}" depends on unknown task "${d}"`);
  if (byId.size !== tasks.length) throw new Error('duplicate task ids');

  const duration = (t: PlanTask): number => {
    const v = velocity[t.department]?.[t.size];
    if (!v) throw new Error(`no velocity for department "${t.department}"`);
    return v.hours * (1 - Math.min(1, Math.max(0, t.progress ?? 0)));
  };
  const cap = (d: string): number => {
    const c = capacity[d];
    if (c === undefined || c < 1) { warnings.push(`department "${d}" has no capacity configured; assuming 1`); return 1; }
    return c;
  };

  // longest remaining chain (own duration + longest dependent chain), memoised; detects cycles
  const dependents = new Map<string, string[]>(tasks.map((t) => [t.id, []]));
  for (const t of tasks) for (const d of t.dependsOn) dependents.get(d)!.push(t.id);
  const chain = new Map<string, number>(); const visiting = new Set<string>();
  const chainOf = (id: string): number => {
    const known = chain.get(id); if (known !== undefined) return known;
    if (visiting.has(id)) throw new Error(`dependency cycle through "${id}"`);
    visiting.add(id);
    const t = byId.get(id)!;
    const v = duration(t) + Math.max(0, ...dependents.get(id)!.map(chainOf));
    visiting.delete(id); chain.set(id, v); return v;
  };
  for (const t of tasks) chainOf(t.id);

  const end = new Map<string, number>(); const start = new Map<string, number>();
  const slots = new Map<string, number[]>(); // department -> end time of each busy slot
  let remaining = [...tasks]; let now = 0;
  const order = (a: PlanTask, b: PlanTask) => (chain.get(b.id)! - chain.get(a.id)!) || ((b.priority ?? 0) - (a.priority ?? 0)) || (a.id < b.id ? -1 : 1);

  while (remaining.length) {
    const ready = remaining.filter((t) => t.dependsOn.every((d) => end.has(d) && end.get(d)! <= now)).sort(order);
    let startedAny = false;
    for (const t of ready) {
      const busy = (slots.get(t.department) ?? []).filter((e) => e > now);
      slots.set(t.department, busy);
      if (busy.length < cap(t.department)) {
        const e = now + duration(t);
        start.set(t.id, now); end.set(t.id, e); busy.push(e);
        remaining = remaining.filter((r) => r.id !== t.id); startedAny = true;
      }
    }
    if (!remaining.length) break;
    // advance to the next moment something finishes
    const upcoming = [...end.values()].filter((e) => e > now);
    if (!upcoming.length && !startedAny) throw new Error('scheduler stalled (unmet dependency)');
    now = upcoming.length ? Math.min(...upcoming) : now;
  }

  const total = Math.max(0, ...end.values());
  // critical path: walk back from the task that ends last through the dependency that ended last
  const critical = new Set<string>(); const path: string[] = [];
  let cur = [...end.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  while (cur) {
    critical.add(cur); path.unshift(cur);
    const deps = byId.get(cur)!.dependsOn;
    cur = deps.length ? [...deps].sort((a, b) => end.get(b)! - end.get(a)! || (a < b ? -1 : 1))[0] : undefined;
  }
  return {
    tasks: tasks.map((t) => ({ id: t.id, department: t.department, startHour: start.get(t.id)!, endHour: end.get(t.id)!, critical: critical.has(t.id) }))
      .sort((a, b) => a.startHour - b.startHour || (a.id < b.id ? -1 : 1)),
    totalHours: total,
    criticalPath: path,
    warnings: [...new Set(warnings)],
  };
}

/** Convert an offset in hours to a date. Kept separate so the schedule itself stays clock-free. */
export function at(now: Date, hours: number): Date { return new Date(now.getTime() + hours * 3_600_000); }

export interface Burn { done: number; total: number; percent: number }
/** Share of tasks done, weighted by typical hours so an L task counts more than an S one. */
export function progressOf(tasks: readonly (PlanTask & { done: boolean })[], velocity: VelocityTable): Burn {
  let done = 0; let total = 0;
  for (const t of tasks) {
    const h = velocity[t.department]?.[t.size]?.hours ?? DEFAULT_HOURS[t.size];
    total += h; if (t.done) done += h; else done += h * Math.min(1, Math.max(0, t.progress ?? 0));
  }
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 1000) / 10 };
}
