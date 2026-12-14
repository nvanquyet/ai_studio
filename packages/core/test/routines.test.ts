import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyRoutines, loadConfig, loadRoutines, planRoutines, projectSchema, routinesSchema, validateRoutines, type RoutineAgentRef, type PaperclipApi, type ProjectConfig } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = path.resolve(here, '../../../config');
const { studio, projects } = loadConfig(configDir, (d) => readdirSync(d));
const routines = loadRoutines(configDir, studio);
const project: ProjectConfig = projectSchema.parse({ version: 1, id: 'game-a', name: 'Game A', repo: 'C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects\\game-a', engine: 'web', profile: 'lean', test: { command: 'npm test' } });
const agent = (department: string, role: string, projectId = 'game-a'): RoutineAgentRef => ({ id: `${projectId}-${department}-${role}`, name: `${department}/${role}`, metadata: { studio: { project: projectId, department, role } } });

describe('routines catalog', () => {
  it('real catalog is valid and names only roles that exist', () => {
    expect(validateRoutines(routines, studio)).toEqual([]);
    expect(routines.routines.length).toBeGreaterThanOrEqual(7);
    expect(projects.length).toBeGreaterThan(0);
  });
  it('rejects duplicate ids, bad cron and unknown roles', () => {
    const base = { version: 1, timezone: 'UTC', routines: [{ id: 'aa', title: 'Title one', department: 'pmo', role: 'producer', cron: '0 8 * * *', prompt: 'x'.repeat(30) }] };
    expect(routinesSchema.safeParse({ ...base, routines: [base.routines[0], base.routines[0]] }).success).toBe(false);
    expect(routinesSchema.safeParse({ ...base, routines: [{ ...base.routines[0], cron: '0 8 * *' }] }).success).toBe(false);
    const bad = routinesSchema.parse({ ...base, routines: [{ ...base.routines[0], role: 'ghost' }] });
    expect(validateRoutines(bad, studio)[0]).toMatch(/pmo\/ghost/);
  });
});

describe('planRoutines', () => {
  const all = studio.departments.flatMap((d) => d.roles.map((r) => agent(d.id, r.id)));
  it('uses the fallback when the department is off in the profile (lean has no chief of staff)', () => {
    const plan = planRoutines(routines, studio, project, all);
    const weekly = plan.find((p) => p.def.id === 'weekly-report')!;
    expect(weekly.assignee).toMatchObject({ department: 'pmo', role: 'producer' });
    expect(weekly.title).toBe('[game-a] Weekly CTO report');
  });
  it('skips routines whose department is off and has no fallback', () => {
    const plan = planRoutines(routines, studio, project, all);
    const fin = plan.find((p) => p.def.id === 'finance-report')!;
    expect(fin.assignee).toBeNull();
    expect(fin.skipped).toMatch(/profile "lean"/);
  });
  it('only uses agents of this project', () => {
    const plan = planRoutines(routines, studio, project, [agent('pmo', 'producer', 'other')]);
    expect(plan.find((p) => p.def.id === 'daily-standup')!.skipped).toMatch(/not seeded/);
  });
  it('description carries the prompt, the project and the standing rules', () => {
    const d = planRoutines(routines, studio, project, all).find((p) => p.def.id === 'daily-standup')!.description;
    expect(d).toMatch(/standup/);
    expect(d).toMatch(/Project: Game A \(game-a\)/);
    expect(d).toMatch(/Anything that needs the CTO/);
  });
});

type Call = { method: string; route: string; body?: unknown };
function fakeApi(existing: unknown[], detail: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const api: PaperclipApi = {
    async request<T>(method: string, route: string, body?: unknown) {
      calls.push({ method, route, body });
      if (method === 'GET' && route.endsWith('/routines')) return existing as T;
      if (method === 'GET' && route.startsWith('/routines/')) return (detail[route] ?? {}) as T;
      if (method === 'POST' && route.endsWith('/routines')) return { id: 'r-new' } as T;
      return {} as T;
    },
  };
  return { api, calls };
}

describe('applyRoutines', () => {
  const all = studio.departments.flatMap((d) => d.roles.map((r) => agent(d.id, r.id)));
  const items = planRoutines(routines, studio, project, all);
  const standup = items.filter((i) => i.def.id === 'daily-standup');

  it('creates paused routines with a schedule trigger by default, active with enable', async () => {
    const a = fakeApi([]);
    const rep = await applyRoutines(a.api, 'c1', 'p1', routines, standup);
    expect(rep.created).toEqual(['[game-a] Daily standup']);
    expect(a.calls.find((c) => c.method === 'POST' && c.route === '/companies/c1/routines')!.body).toMatchObject({ status: 'paused', projectId: 'p1', assigneeAgentId: 'game-a-pmo-producer' });
    expect(a.calls.find((c) => c.route === '/routines/r-new/triggers')!.body).toMatchObject({ kind: 'schedule', cronExpression: '0 8 * * *', timezone: 'Asia/Ho_Chi_Minh' });
    const b = fakeApi([]);
    await applyRoutines(b.api, 'c1', 'p1', routines, standup, { enable: true });
    expect(b.calls.find((c) => c.route === '/companies/c1/routines' && c.method === 'POST')!.body).toMatchObject({ status: 'active' });
  });
  it('is idempotent: identical routine is left alone', async () => {
    const it0 = standup[0]!;
    const a = fakeApi([{ id: 'r1', title: it0.title }], { '/routines/r1': { description: it0.description, assigneeAgentId: it0.assignee!.agentId, triggers: [{ id: 't1', kind: 'schedule', cronExpression: '0 8 * * *', timezone: 'Asia/Ho_Chi_Minh' }] } });
    const rep = await applyRoutines(a.api, 'c1', 'p1', routines, standup);
    expect(rep.unchanged).toHaveLength(1);
    expect(a.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });
  it('updates drifted description and schedule but never changes status', async () => {
    const it0 = standup[0]!;
    const a = fakeApi([{ id: 'r1', title: it0.title }], { '/routines/r1': { description: 'old', assigneeAgentId: it0.assignee!.agentId, triggers: [{ id: 't1', kind: 'schedule', cronExpression: '0 9 * * *', timezone: 'UTC' }] } });
    const rep = await applyRoutines(a.api, 'c1', 'p1', routines, standup);
    expect(rep.updated).toHaveLength(1);
    const writes = a.calls.filter((c) => c.method !== 'GET');
    expect(writes.map((w) => w.route)).toEqual(['/routines/r1', '/routine-triggers/t1']);
    for (const w of writes) expect(Object.keys(w.body as object)).not.toContain('status');
  });
  it('dry run writes nothing and reports skipped routines', async () => {
    const a = fakeApi([]);
    const rep = await applyRoutines(a.api, 'c1', 'p1', routines, items, { dryRun: true });
    expect(rep.created.length).toBeGreaterThan(0);
    expect(rep.skipped.length).toBeGreaterThan(0);
    expect(a.calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
