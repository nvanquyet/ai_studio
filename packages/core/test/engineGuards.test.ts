import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/loader.js';
import { pathVarsFor } from '../src/paths.js';
import { projectSchema } from '../src/config.js';
import { realGit, commitAll } from '../src/gate/git.js';
import { prepareInstance } from '../src/agency/instance.js';
import { atomic, control, stateOf } from '../src/agency/state.js';
import { tick } from '../src/agency/engine.js';
import { BREAKER } from '../src/agency/guards.js';
import type { PaperclipApi } from '../src/paperclip/client.js';

const config = path.resolve(import.meta.dirname, '../../../config');
const cfg = loadConfig(config, readdirSync);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-guards-'));
const vars = { ...pathVarsFor(config), PROJECTS: path.join(tmp, 'projects') };
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function setup(id: string) {
  const project = projectSchema.parse({ version: 1, repo: path.join(vars.PROJECTS, id), id, name: 'Guard ' + id, profile: 'production', engine: 'none', baseBranch: 'trunk', test: { command: 'node --version' } });
  mkdirSync(project.repo, { recursive: true });
  realGit(project.repo, ['init', '-q', '-b', 'trunk']);
  writeFileSync(path.join(project.repo, 'README.md'), '# game');
  commitAll(project.repo, 'init');
  const dir = prepareInstance(vars, cfg, project, 'http://127.0.0.1:1/api');
  const ctrl = control(dir, project.id); ctrl.running = true; atomic(path.join(dir, 'control.json'), ctrl);
  atomic(path.join(dir, 'input.json'), { brief: 'Test brief', gdd: 'Test design', reference: '' });
  const paused: string[] = [];
  const agents = [{ id: 'a1', status: 'idle', metadata: { studio: { project: id, department: 'engineering' } } }];
  const api = { async request(method: string, route: string) {
    if (route === '/companies') return [{ id: 'c', name: cfg.studio.company.name }];
    if (route.endsWith('/projects')) return [{ id: 'p', name: project.name }];
    if (route.endsWith('/agents') && method === 'GET') return agents;
    if (route.endsWith('/pause')) { paused.push(route.split('/')[2]!); return {}; }
    if (route.includes('/issues') && method === 'GET') return [];
    if (route.endsWith('/secrets') || route.includes('/heartbeat-runs') || route.endsWith('/comments')) return [];
    return {};
  } } as PaperclipApi;
  return { project, dir, api, paused };
}

describe('dispatcher loop guards', () => {
  it('pauses the project itself after the same planning error repeats, pauses its agents and writes the reason', async () => {
    const { project, dir, api, paused } = setup('guard-loop');
    let calls = 0;
    const model = async () => { calls++; return { text: 'not json at all', tokens: 1, viewed: [] }; };
    for (let i = 0; i < BREAKER.project + 3 && control(dir, project.id).running; i++) {
      await tick(dir, { api, model });
      const s = stateOf(dir); delete s.retryAt; atomic(path.join(dir, 'state.json'), s);
    }
    const s = stateOf(dir);
    expect(control(dir, project.id).running).toBe(false);
    expect(s.autoPaused).toBeTruthy();
    expect(paused).toContain('a1');
    expect(calls).toBeLessThanOrEqual(BREAKER.project * 3);
    // Stopped: further ticks spend nothing.
    const before = calls;
    await tick(dir, { api, model });
    expect(calls).toBe(before);
    const reports = path.join(vars.DATA, 'reports', project.id);
    const ops = path.join(reports, 'ops');
    expect(readdirSync(ops).some((f) => readFileSync(path.join(ops, f), 'utf8').includes('Auto-paused'))).toBe(true);
    rmSync(reports, { recursive: true, force: true });
  }, 120_000);

  it('moves the work to the fallback at once when an account is down (CLI missing), instead of retrying it', async () => {
    const { project, dir, api } = setup('guard-down');
    const used: string[] = [];
    const model = async (t: { account: string }) => {
      used.push(t.account);
      if (used.length === 1) throw Error('spawn codex ENOENT');
      return { text: 'still not json', tokens: 1, viewed: [] };
    };
    await tick(dir, { api, model });
    const s = stateOf(dir);
    expect(used.length).toBeGreaterThanOrEqual(2);
    expect(used[1]).not.toBe(used[0]);
    expect(s.down?.[used[0]!]).toMatch(/ENOENT/);
    expect(s.quota[used[0]!]).toBeGreaterThan(Date.now() + 20 * 60_000);
    rmSync(path.join(vars.DATA, 'reports', project.id), { recursive: true, force: true });
  }, 60_000);
});
