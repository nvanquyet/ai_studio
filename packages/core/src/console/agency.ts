import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import type { LoginState } from '../accountsStatus.js';
import { preflight, preflightMarkdown, type PreflightIo, type PreflightReport } from '../agency/preflight.js';
import { writeStepReport } from '../ops/changeReport.js';
import { machineIo } from '../studioLayout/machine.js';
import path from 'node:path';
import { routesFor, isActive } from '../accounts.js';
import { type ProjectConfig } from '../config.js';
import { type LoadedConfig } from '../loader.js';
import { pathVarsFor } from '../paths.js';
import { asList } from '../paperclip/client.js';
import { setupProject } from '../seed/projectSetup.js';
import { prepareInstance } from '../agency/instance.js';
import { atomic, briefSchema, control, instance, read, readBrief, stateOf } from '../agency/state.js';
import { loadItems } from '../agency/planner.js';
import { completed, progress, type Item } from '../agency/roadmap.js';
import type { ConsoleDeps } from './server.js';
import type { RawAgent, RawIssue } from './model.js';

export function agency(deps: ConsoleDeps, config: () => LoadedConfig, company: () => Promise<string>, logins: () => Promise<Record<string, LoginState>> = async () => ({})) {
  const vars = () => pathVarsFor(deps.configDir);
  const api = (deps.paperclipOrigin ?? 'http://127.0.0.1:3100') + '/api';
  const root = (p: ProjectConfig) => instance(vars(), p);
  const running = new Map<string, ChildProcess>();
  const starting = new Set<string>();
  const prepare = (p: ProjectConfig) => prepareInstance(vars(), config(), p, api);
  const launch = (dir: string) => {
    if (running.has(dir)) return;
    const child = spawn(process.execPath, [path.join(dir, 'scripts/dispatcher.mjs')], { cwd: dir, windowsHide: true, stdio: ['ignore','ignore','pipe'] });
    running.set(dir, child);
    child.stderr?.on('data', (d) => appendFileSync(path.join(dir, 'runner.log'), d));
    child.on('error', (err) => appendFileSync(path.join(dir,'runner.log'), String(err)));
    child.once('close', () => running.delete(dir));
  };
  const restore = () => {
    for (const p of config().projects) {
      const dir = root(p);
      if (p.access !== 'write' || !existsSync(path.join(dir,'engine.json'))) continue;
      const c = control(dir, p.id);
      const s = stateOf(dir);
      if (c.running && (!s.finished || c.revision !== s.planned)) launch(dir);
    }
  };
  async function io(p: ProjectConfig): Promise<PreflightIo> {
    const states = await logins().catch(() => ({} as Record<string, LoginState>));
    return machineIo(p, { logins: states, paperclip: async () => { try { await deps.api.request('GET', '/health'); return true; } catch { return false; } } });
  }
  /** Run every check, write ROOT/Reports/checks/<time>-preflight.md, return the list (the console shows it; Start refuses on errors). */
  async function check(p: ProjectConfig): Promise<PreflightReport & { report: string }> {
    const dir = prepare(p);
    const r = await preflight(p, config(), vars(), readBrief(dir, p), await io(p), Math.max(1, stateOf(dir).phase));
    let report = '';
    try { report = writeStepReport(vars().DATA, p.id, 'checks', 'Preflight ' + (r.ok ? 'READY' : 'BLOCKED'), preflightMarkdown(r)); } catch { /* reporting never blocks */ }
    return { ...r, report };
  }
  async function act(p: ProjectConfig, action: string, body: Record<string, unknown>) {
    const dir = prepare(p);
    const c = control(dir, p.id);
    const file = path.join(dir, 'control.json');
    if (stateOf(dir).finished && (action === 'intent' || action === 'brief')) c.running = false;
    if (action === 'pause') {
      starting.delete(p.id);
      c.running = false;
      atomic(file, c);
      const all = asList<RawAgent>(await deps.api.request('GET','/companies/' + await company() + '/agents'),'agents');
      const agents = all.filter((a) => a.metadata?.studio?.project === p.id && !['paused','terminated'].includes(a.status ?? ''));
      const latest = control(dir, p.id);
      latest.pausedAgents = [...new Set([...latest.pausedAgents, ...agents.map((a) => a.id)])];
      latest.running = false;
      atomic(file, latest);
      await Promise.all(agents.map((a) => deps.api.request('POST','/agents/' + a.id + '/pause',{})));
      return;
    }
    if (action === 'brief') {
      const input = briefSchema.parse(body);
      atomic(path.join(dir,'input.json'), input);
      c.revision++;
    } else if (action === 'intent') {
      const text = String(body.text ?? '').trim();
      if (!text || text.length > 6000) throw Error('Intent must be 1–6000 characters');
      c.messages.push({ text, id: randomUUID(), at: new Date().toISOString(), revision: c.revision + 1 });
      c.revision++;
    } else if (action === 'grant') {
      const gate = stateOf(dir).gate;
      if (!gate || body.key !== gate.key || !c.running) throw Error('Expired Client decision');
      c.grants.push(gate.key);
    } else if (action === 'start') {
      if (starting.size) throw Error('Start already in progress');
      const other = config().projects.find((x) => x.id !== p.id && control(root(x), x.id).running && !stateOf(root(x)).finished);
      if (other) throw Error('Pause ' + other.name + ' before starting this project');
      const input = readBrief(dir, p);
      if (!input.brief.trim() || !input.gdd.trim()) throw Error('Please provide the Master Prompt and GDD');
      // Preflight: refuse to start a flow that would only spin (no editor, no login, missing GDD sections, dirty repo...).
      const ready = await check(p);
      if (!ready.ok) throw Error('Check failed, fix these before Start:\n' + ready.errors.map((e) => '- ' + e.group + ' / ' + e.label + ': ' + e.detail + (e.fix ? ' -> ' + e.fix : '')).join('\n'));
      starting.add(p.id);
      try {
        atomic(path.join(dir, 'input.json'), input);
        await setupProject(deps.api, config().studio, p, vars());
        await deps.applyToAgents(p.id);
        const latest = control(dir, p.id);
        if (latest.revision !== c.revision || !starting.has(p.id)) throw Error('Start interrupted. Check the latest inputs.');
        // Maintenance may have paused a pre-existing board before it had an isolated flow.
        // Resume only the previously active IDs, on demand, after an explicit Start.
        if (stateOf(dir).planned < 0) {
          const paused = read<{ id: string }[]>(path.join(vars().DATA, 'logs', 'pre-upgrade-agents.json'), []);
          if (paused.length) {
            const ids = new Set(paused.map((a) => a.id));
            const agents = asList<RawAgent>(await deps.api.request('GET', '/companies/' + await company() + '/agents'), 'agents');
            const eligible = agents.filter((a) => a.metadata?.studio?.project === p.id && a.status === 'paused' && ids.has(a.id));
            c.pausedAgents = [...new Set([...c.pausedAgents, ...eligible.map((a) => a.id)])];
          }
        }
        if (!starting.has(p.id) || control(dir,p.id).revision !== c.revision) throw Error('Start interrupted');
        c.running = true;
        // A Start by the Client clears an automatic pause (loop breaker): the Client has seen the reason and decided to continue.
        const st = stateOf(dir);
        if (st.autoPaused) { st.autoPaused = undefined; st.streak = undefined; atomic(path.join(dir, 'state.json'), st); }
      } finally { starting.delete(p.id); }
    } else throw Error('Unknown flow action');
    atomic(file, c);
    if (c.running) launch(dir);
  }
  function status(cfg: LoadedConfig, p: ProjectConfig, issues: RawIssue[]) {
    const dir = root(p);
    const c = control(dir, p.id);
    const s = stateOf(dir);
    let items: Item[] = [];
    try { items = loadItems(p.repo); } catch (error) { s.error = String(error).slice(0, 400); }
    const routes = routesFor(cfg.studio, cfg.accounts, p);
    const nodes = items.map((x) => {
      const id = s.issued[x.id];
      return { ...x, issue: id, identifier: id ? s.tasks[id]?.identifier : null,
        status: completed(s,x.id) ? 'merged' : (issues.find((i) => i.id === id)?.status ?? 'planned') };
    });
    const input = readBrief(dir,p);
    const chat = [...c.messages.map((x) => ({ ...x, who: 'Client', pending: (x.revision ?? c.revision) > s.planned })), ...s.responses.map((x) => ({ ...x, who: 'CTO Agent' }))].sort((a,b) => a.at.localeCompare(b.at));
    return {
      running: c.running && !s.finished, readOnly: p.access === 'read-only', phase: s.phase, finished: s.finished,
      pending: c.revision !== s.planned, pendingCount: c.messages.filter((x) => (x.revision ?? c.revision) > s.planned).length, busy: s.busy, error: s.error, gate: s.gate, log: s.log.slice(-20), chat,
      quota: s.quota, tokens: s.tokens, nodes, autoPaused: s.autoPaused ?? null, down: s.down ?? {},
      parked: Object.values(s.tasks).filter((e) => e.parkedAt !== undefined && !e.merged).map((e) => ({ identifier: e.identifier, why: e.parkedWhy ?? e.error?.slice(0, 300) ?? '' })),
      layout: p.layout ? { root: p.layout.root, unity: p.layout.unity ?? null } : null, ...progress(items, s), ready: !!(input.brief.trim() && input.gdd.trim()),
      roles: Object.entries(routes).map(([role,t]) => ({ role, account: t.account, model: t.model,
        active: isActive(t, Math.max(1,s.phase)), fallback: t.fallback?.account })),
      tasks: issues.map((i) => ({ id: i.id, identifier: i.identifier, title: i.title, status: i.status, updated: i.updatedAt, error: s.tasks[i.id]?.error })),
    };
  }
  function canWake(p: ProjectConfig, role?: string) {
    const dir = root(p);
    if (p.access !== 'write' || !role || !control(dir,p.id).running) return false;
    const s = stateOf(dir);
    const cfg = config();
    const target = routesFor(cfg.studio,cfg.accounts,p)[role];
    return !!target && !s.finished && isActive(target,Math.max(1,s.phase)) &&
      cfg.accounts.accounts[target.account]?.kind !== 'api_key' && !(s.quota[target.account]! > Date.now());
  }
  const isRunning = (p: ProjectConfig) => existsSync(path.join(root(p), 'engine.json')) && control(root(p), p.id).running && !stateOf(root(p)).finished;
  return { status, prepare, restore, act, canWake, check, isRunning, brief: (p: ProjectConfig) => readBrief(root(p),p) };
}
