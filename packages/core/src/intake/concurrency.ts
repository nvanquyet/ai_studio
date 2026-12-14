import type { StudioConfig } from '../config.js';

export interface RunningWork {
  department: string;
}

export interface SlotVerdict {
  ok: boolean;
  /** Why not. Absent when ok. */
  reason?: 'department_full' | 'provider_full';
}

/**
 * May one more run start for `department`? Pure.
 * Two caps apply: the department's maxConcurrent and its provider's maxConcurrent (shared across all departments on that provider).
 * Subscription usage costs 0 in Paperclip budgets, so these caps are the only brake on subscription rate limits.
 */
export function canStart(studio: StudioConfig, running: readonly RunningWork[], department: string): SlotVerdict {
  const dept = studio.departments.find((d) => d.id === department);
  if (!dept) throw new Error(`unknown department "${department}"`);
  const inDept = running.filter((r) => r.department === department).length;
  if (inDept >= dept.maxConcurrent) return { ok: false, reason: 'department_full' };

  const provider = studio.adapterProvider[dept.adapter];
  const cap = provider ? studio.providers[provider]?.maxConcurrent : undefined;
  if (provider && cap !== undefined) {
    const sameProvider = new Set(studio.departments.filter((d) => studio.adapterProvider[d.adapter] === provider).map((d) => d.id));
    const inProvider = running.filter((r) => sameProvider.has(r.department)).length;
    if (inProvider >= cap) return { ok: false, reason: 'provider_full' };
  }
  return { ok: true };
}

/** From waiting departments (oldest first) choose those that may start now without exceeding any cap. Pure; order preserved. */
export function pickStartable(studio: StudioConfig, running: readonly RunningWork[], waiting: readonly string[]): string[] {
  const started: RunningWork[] = [...running];
  const out: string[] = [];
  for (const d of waiting) {
    if (canStart(studio, started, d).ok) {
      started.push({ department: d });
      out.push(d);
    }
  }
  return out;
}
