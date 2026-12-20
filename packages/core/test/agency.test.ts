import { choose } from '../src/agency/engine.js';
import { agyLimits, codexLimits } from '../src/console/quota.js';
import { describe, expect, it, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/loader.js';
import { pathVarsFor } from '../src/paths.js';
import { projectSchema, routeSchema } from '../src/config.js';
import { buildAccountsView } from '../src/console/accountsView.js';
import { planSeed } from '../src/seed/plan.js';
import { routesFor, validateAccounts } from '../src/accounts.js';
import { realGit, commitAll } from '../src/gate/git.js';
import { prepareInstance } from '../src/agency/instance.js';
import { atomic, control, emptyState, read, stateOf, type Runtime } from '../src/agency/state.js';
import { clientGate, progress, roadmap, validatePlan } from '../src/agency/roadmap.js';
import { assertAllowed, locate, worktrees, type Issue } from '../src/agency/workspace.js';
import { tick } from '../src/agency/engine.js';
import type { PaperclipApi } from '../src/paperclip/client.js';
import { loadItems } from '../src/agency/planner.js';

const config = path.resolve(import.meta.dirname, '../../../config');
const cfg = loadConfig(config, readdirSync);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-isolated-'));
const vars = { ...pathVarsFor(config), PROJECTS: path.join(tmp, 'projects') };
const project = projectSchema.parse({ version: 1, repo: path.join(vars.PROJECTS, 'game'), id: 'game', name: 'Test', profile: 'production', engine: 'none', baseBranch: 'trunk', test: {command: 'node --version'} });
const routes = routesFor(cfg.studio, cfg.accounts, project);
const items = roadmap.parse({ items: [1,2,3,4,5].map((n) => ({ id: 'GF-' + n, title: 'Stage ' + n, department: 'engineering', phase: n,
  after: n > 1 ? ['GF-' + (n - 1)] : [], body: 'Deliver evidence', review: ['design/gdd/' + n + '.md'] })) }).items;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('autonomous production', () => {
  it('reports only unexpired quota data and handles partial session logs', () => {
    const reset = new Date(Date.now() + 3600000).toISOString();
    expect(agyLimits('1\tDaily Limit Remaining\t18.5%\t' + reset)).toEqual([{name:'Daily', remaining:18.5, reset}]);
    const log = JSON.stringify({ payload: { rate_limits: {
      primary: { window_minutes: 300, used_percent: 34, resets_at: Date.parse(reset) / 1000 },
      secondary: { window_minutes: 10080, used_percent: 60, resets_at: 1 },
    } } });
    expect(codexLimits('...\n' + log + '\n{"rate_limits":{')).toEqual([{name:'5h', remaining:66, reset}]);
  });
  it('routes the CTO and every department, validates provider models and maps the worker adapter', () => {
    const view = buildAccountsView(cfg.studio, cfg.accounts, [project], {});
    expect(view.projects[0]?.rows).toHaveLength(19);
    expect(view.accounts.map((a) => a.id).sort()).toEqual(['antigravity-main','claude-main','codex-main']);
    expect(routes.security).toMatchObject({ mode: 'phase', fromPhase: 4 });
    const moved = { ...project, routes: { engineering: routeSchema.parse({ account: 'claude-main', model: 'claude-sonnet-5-5', effort: 'low' }) } };
    expect(validateAccounts(cfg.studio, cfg.accounts, [moved])).toEqual([]);
    const agent = planSeed(cfg.studio, cfg.accounts, moved, { agentNames: new Set(), secrets: new Map() }, { allowedRoots: [vars.PROJECTS] }).agents.find((a) => a.department === 'engineering');
    expect(agent?.create).toMatchObject({ adapterType: 'claude_local', adapterConfig: { effort: 'low', engine: 'cli', env: { ANTHROPIC_API_KEY: '' } } });
    moved.routes.engineering.model = 'gpt-5.6-luna';
    expect(validateAccounts(cfg.studio, cfg.accounts, [moved])).not.toEqual([]);
  });
  it('blocks cycles, missing phases, early activation, external actions and configured patterns', () => {
    const valid = (xs: typeof items) => validatePlan({ items: xs }, routes, emptyState(), []);
    expect(() => valid(items.slice(1))).toThrow(/Missing phase/);
    expect(() => valid([{ ...items[0]!, after: ['GF-1'] }, ...items.slice(1)])).toThrow(/cycle/);
    expect(() => valid([{ ...items[0]!, department: 'security' }, ...items.slice(1)])).toThrow(/Unavailable/);
    expect(clientGate({ ...items[0]!, title: 'Publish to Steam' })).toBe('publish');
    expect(clientGate({ ...items[0]!, title: 'Buy paid credits' })).toBe('paid');
    const r = { project: { flow: { codePaths: ['Game/**'], excludePaths: ['**/Tests/**'], bannedPatterns: ['Forbidden'] } } } as Runtime;
    expect(() => assertAllowed(r, ['Game/ui.cs'], '+++ b/Game/ui.cs\n+Forbidden()')).toThrow(/rule violation/);
    expect(() => assertAllowed(r, ['Game/Tests/ui.cs'], '+++ b/Game/Tests/ui.cs\n+Forbidden()')).not.toThrow();
  });
  it('copies a standalone runtime, recovers a shared-workspace commit and completes five reviewed phases on a real Git repo', async () => {
    const repo = project.repo;
    mkdirSync(repo,{recursive:true});
    realGit(repo,['init','-q','-b','trunk']);
    writeFileSync(path.join(repo,'runner.ps1'),'# evidence');
    const first = commitAll(repo,'Legacy work');
    const dir = prepareInstance(vars,cfg,project,'http://127.0.0.1:1/api');
    const other = prepareInstance(vars,cfg,{ ...project, id: 'second', repo: path.join(vars.PROJECTS,'second') },'http://127.0.0.1:1/api');
    expect(other).not.toBe(dir);
    expect(existsSync(path.join(other,'input.json'))).toBe(false);
    expect(execFileSync(process.execPath,['scripts/dispatcher.mjs','--once'], {cwd:dir,encoding:'utf8'})).toBe('');
    const r = read<Runtime>(path.join(dir, 'runtime.json'), null!);
    const legacy = locate(r,{ identifier:'AIG-15',status:'done',description:'tools runner.ps1' } as Issue,'Commit: ' + first.slice(0,7),{identifier:'AIG-15'});
    expect(legacy.merged).toBe(first);
    const ctrl = control(dir,project.id);
    ctrl.running = true;
    atomic(path.join(dir,'control.json'),ctrl);
    atomic(path.join(dir,'input.json'),{ brief:'Test brief',gdd:'Test design',reference:'' });
    const agents: any[] = [];
    const board: any[] = [{ id:'foreign', projectId:'another', status:'done', title:'[GF-1] Ignore me' }];
    const api = { async request(method: string, route: string, body: any = {}) {
      if (route === '/companies') return [{id:'c',name:cfg.studio.company.name}];
      if (route.endsWith('/projects')) return [{id:'p',name:'Test'}];
      if (route.endsWith('/agents')) {
        if (method === 'GET') return agents;
        const a = { ...body, id:'ag'+agents.length, status:'idle', lifecycleState:'ready' }; agents.push(a); return a;
      }
      if (route.startsWith('/agents/')) {
        const a = agents.find((x) => x.id === route.split('/')[2]);
        return Object.assign(a, route.endsWith('/pause') ? {status:'paused'} : route.endsWith('/resume') ? {status:'idle'} : body);
      }
      if (route.includes('/companies/c/issues')) {
        if (method === 'GET') return board;
        const task = { ...body, id:'i'+board.length,identifier:'TEST-'+board.length }; board.push(task); return task;
      }
      if (route.endsWith('/comments') || route.endsWith('/secrets') || route.includes('/heartbeat-runs')) return [];
      if (route.startsWith('/issues/')) return Object.assign(board.find((x) => x.id === route.slice(8)),body);
      throw Error('Unexpected ' + route);
    }} as PaperclipApi;
    let plans = 0, cto = 0, reviews = 0;
    const model = async (t: {account:string}, _a: unknown, prompt: string) => {
      let text = '';
      if (prompt.includes('ONLY JSON')) {
        if (!plans++ && t.account === 'codex-main') throw Error('usage limit');
        expect(t.account).toBe('antigravity-main');
        const steer = prompt.includes('New Client messages ["Switch to controller support"]');
        text = JSON.stringify({ reply:steer ? 'Controller support added' : 'Plan accepted', items, phaseAccepted:true,
          directions: steer ? [{item:'GF-1',text:'Support controller navigation in the menu'}] : [] });
      } else if (prompt.includes('CTO: APPROVE')) { cto++; text = 'CTO: APPROVE'; }
      else { reviews++; text = 'VERDICT: PASS'; }
      return {text,tokens:10,viewed:[]};
    };
    const run = async () => { await tick(dir,{api,model}); expect(stateOf(dir).error).toBeUndefined(); };
    await run();
    expect(loadItems(repo)).toHaveLength(5);
    expect(stateOf(dir).quota['codex-main']).toBeGreaterThan(Date.now());
    await run();
    expect(board).toHaveLength(2);
    const inFlight = board[1];
    const originalCwd = inFlight.assigneeAdapterOverrides.adapterConfig.cwd;
    inFlight.status = 'in_review';
    ctrl.messages.push({id:'mid-task', text:'Switch to controller support', at:new Date().toISOString(), revision:++ctrl.revision});
    atomic(path.join(dir,'control.json'),ctrl);
    await tick(dir,{api, model:async () => ({ text:'invalid JSON',tokens:1,viewed:[] })});
    const failed = stateOf(dir);
    expect(failed.planned).toBeLessThan(ctrl.revision);
    expect(inFlight.status).toBe('in_review');
    expect(failed.tasks[inFlight.id]?.checks).toBeUndefined();
    delete failed.retryAt;
    atomic(path.join(dir,'state.json'),failed);
    await run();
    expect(board).toHaveLength(2);
    expect(inFlight.status).toBe('in_progress');
    expect(inFlight.comment).toContain('Support controller navigation');
    expect(inFlight.assigneeAdapterOverrides.adapterConfig.cwd).toBe(originalCwd);
    expect(stateOf(dir).responses.at(-1)).toMatchObject({revision:ctrl.revision,text:'Controller support added'});
    expect(stateOf(dir).tasks[inFlight.id]?.direction?.sent).toBe(true);
    expect(reviews).toBe(0);
    for (let n=1; n<=5; n++) {
      const task = board[n];
      expect(task).toBeDefined();
      const cwd = task.assigneeAdapterOverrides.adapterConfig.cwd;
      expect(worktrees(repo).some((w) => w.cwd === cwd)).toBe(true);
      mkdirSync(path.join(cwd,'design/gdd'),{recursive:true});
      writeFileSync(path.join(cwd,'design/gdd', n+'.md'),'Done '+n);
      commitAll(cwd,task.title);
      task.status='in_review';
      await run();
      const state = stateOf(dir);
      expect(state.tasks[task.id]?.error).toBeUndefined();
      expect(task.status).toBe('done');
      expect(readFileSync(path.join(repo,'design/gdd',n+'.md'),'utf8')).toBe('Done '+n);
      if (n===1) {
        expect(progress(items,state).overall).toBe(20);
        ctrl.messages.push({id:'client',text:'Change focus',at:new Date().toISOString()}); ctrl.revision++;
        atomic(path.join(dir,'control.json'),ctrl);
      }
      await run();
    }
    const state = stateOf(dir);
    expect([cto,reviews,state.finished,progress(items,state).overall]).toEqual([5,5,true,100]);
    expect(state.tasks.foreign).toBeUndefined();
    expect(stateOf(other)).toEqual(emptyState());
    expect(board).toHaveLength(6);
  }, 60000);
});

it('sends a review away from the account that wrote the work', () => {
  const route = { account: 'a', model: 'm', mode: 'active', fromPhase: 1, fallback: { account: 'b', model: 'n' } };
  const r = { routes: { 'cross-review': route } } as never;
  const s = { phase: 1, quota: {} } as never;
  expect(choose(r, s, 'cross-review', 'a')?.account).toBe('b');
  expect(choose(r, s, 'cross-review', 'b')?.account).toBe('a');
  expect(choose(r, { phase: 1, quota: { b: Date.now() + 60_000 } } as never, 'cross-review', 'a')?.account).toBe('a');
});
