import { z } from 'zod';
import type { Route } from '../config.js';
import { isActive } from '../accounts.js';
import type { State } from './state.js';

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{1,48}$/).refine((x) => !(x in Object.prototype));
const item = z.object({
  id: key, phase: z.number().int().min(1).max(5), department: key,
  title: z.string().trim().min(3).max(200), body: z.string().trim().min(8).max(8000),
  after: z.array(key).default([]), priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  labels: z.array(z.string()).or(z.string().transform((s) => s.split(','))).default([]),
  review: z.array(z.string()).default([]), gate: z.enum(['paid', 'publish']).nullable().optional(),
});
export const roadmap = z.object({ items: z.array(item).min(1).max(500) });
export type Roadmap = z.infer<typeof roadmap>;
export type Item = Roadmap['items'][number];

export function validatePlan(plan: Roadmap, routes: Record<string, Route>, state: State, previous: Item[]) {
  const byId = new Map(plan.items.map((x) => [x.id, x]));
  if (new Set(plan.items.map((x) => x.id.toLowerCase())).size !== plan.items.length) throw Error('Duplicate task id');
  // Only the phase being worked on must be detailed; later phases are optional outlines (the CTO details each when it opens).
  const current = Math.max(1, state.phase);
  if (!plan.items.some((x) => x.phase === current)) throw Error('Missing phase ' + current + ' (detail the items of the current phase)');
  for (const prev of previous) {
    if (!state.issued[prev.id] && !state.reviewed.includes(prev.phase)) continue;
    if (JSON.stringify(byId.get(prev.id)) !== JSON.stringify(prev)) throw Error('Do not rewrite issued task ' + prev.id);
  }
  const done = new Set<string>();
  const visit = (x: Item, stack: string[]) => {
    if (stack.includes(x.id)) throw Error('Dependency cycle at ' + x.id);
    if (done.has(x.id)) return;
    const route = routes[x.department];
    if (!state.issued[x.id] && (!route || ['cto','cross-review'].includes(x.department) || !isActive(route, x.phase) || x.phase < state.phase)) {
      throw Error('Unavailable department or phase for ' + x.id);
    }
    for (const id of x.after) {
      const parent = byId.get(id);
      if (!parent || parent.phase > x.phase) throw Error('Invalid dependency ' + id);
      visit(parent, [...stack, x.id]);
    }
    done.add(x.id);
  };
  for (const x of plan.items) visit(x, []);
  return plan;
}
export const completed = (s: State, id: string) => !!s.tasks[s.issued[id] ?? '']?.merged;
export function progress(items: Item[], s: State) {
  const phases = [1,2,3,4,5].map((phase) => {
    const batch = items.filter((x) => x.phase === phase);
    const done = batch.filter((x) => completed(s, x.id)).length;
    return { phase, done, total: batch.length, percent: batch.length ? Math.floor(done * 100 / batch.length) : 0 };
  });
  // Phase 0 is intake. Each production phase contributes 20%, with final sign-off required for 100%.
  return { phases, overall: s.finished ? 100 : Math.min(99, Math.floor(phases.reduce((a, p) => a + p.percent, 0) / 5)) };
}
export function clientGate(x: Item) {
  const text = [x.title, x.body, ...x.labels].join(' ');
  if (x.gate) return x.gate;
  if (/\b(publish|deploy to production|steam upload|store submission|submit to (steam|store))\b|phát hành lên|đăng lên (steam|store)/i.test(text)) return 'publish';
  if (/\b(paid|purchase|spend|buy|charge card|pay for|paid[-_ ]credits?)\b|trả phí|mua credit/i.test(text)) return 'paid';
  return null;
}
