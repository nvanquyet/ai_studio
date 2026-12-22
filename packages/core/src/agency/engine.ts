import path from 'node:path';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { asList, PaperclipClient, type PaperclipApi } from '../paperclip/client.js';
import { seedCompany } from '../seed/apply.js';
import { isActive } from '../accounts.js';
import { addLog, atomic, control, hash, read, readBrief, stateOf, type Evidence, type Runtime, type State } from './state.js';
import { clientGate, completed } from './roadmap.js';
import { loadItems, plan } from './planner.js';
import { checkAndMerge, Correction, locate, reserve, type Issue } from './workspace.js';
import { ask, type Request } from '../../../../scripts/reviews.mjs';
import type { Target } from '../config.js';
import { currentBranch, realGit } from '../gate/git.js';
import { recordChange, setReportDir, writeStepReport } from '../ops/changeReport.js';
import { BREAKER, bump, classifyError, hourBudget, QUOTA_ERROR } from './guards.js';
import { checkInput, describeMissing } from './inputCheck.js';
import { Park } from './workspace.js';
import { layoutPaths } from '../layout.js';
// Commits on the task branch that the project's base branch does not have (never a hard-coded branch name).
const aheadOfBase = (cwd: string, base: string): boolean => Number(realGit(cwd, ['rev-list', '--count', base + '..HEAD']).trim()) > 0;

type Agent = { id: string; status: string; metadata?: {studio?: { project: string; department: string; role: string; account?: {id: string} }} };
type Run = { id: string; agentId: string; issueId: string; status: string; error?: string; createdAt: string; stderrExcerpt?: string; stdoutExcerpt?: string };
const quotaError = QUOTA_ERROR;
export function resetFrom(text: string, base: number): number | undefined {
  const rel = /resets?\s+in\s+(?:(\d+)\s*d[a-z]*\s*)?(?:(\d+)\s*h[a-z]*\s*)?(?:(\d+)\s*m[a-z]*\s*)?(?:(\d+)\s*s)?/i.exec(text);
  if (rel && (rel[1] || rel[2] || rel[3] || rel[4])) return base + ((+(rel[1] ?? 0)) * 86400 + (+(rel[2] ?? 0)) * 3600 + (+(rel[3] ?? 0)) * 60 + (+(rel[4] ?? 0))) * 1000;
  const abs = /(?:try again at|resets?(?:\s+at)?)\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i.exec(text);
  if (abs) {
    const d = new Date(base);
    if (abs[1]) { const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(abs[1].toLowerCase()); if (mon >= 0) d.setFullYear(+abs[3]!, mon, +abs[2]!); }
    d.setHours((+abs[4]! % 12) + (abs[6]!.toLowerCase() === 'p' ? 12 : 0), +(abs[5] ?? 0), 0, 0);
    if (!abs[1] && d.getTime() <= base) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return undefined;
}
const describe = (err: unknown) => {
  const text = String(err).replace(/\s+/g, ' ');
  // Reviewer verdicts and CTO change requests are normal workflow, not faults: label them so the console does not show them as errors.
  const m = /^(?:\w*Error: )+(Review (?:fail|concerns)|QA failed|QA waiting|Uncommitted work|Commit the requested)/.exec(text);
  return (m ? 'Revision: ' + text.slice(m[0].length - (m[1]?.length ?? 0)) : text).slice(0, 1800);
};
const retry = 60_000;
const secretFree = (text: string) => text.replace(/(?:sk-|Bearer )[\w.-]{12,}/gi, '[redacted]');

// avoid: the author's account. Another account is preferred, but an exhausted one never stalls the work.
export function choose(r: Runtime, s: State, role: string, avoid?: string): Target | undefined {
  const route = r.routes[role];
  if (!route || !isActive(route, Math.max(s.phase, 1))) return;
  const all = [route, route.fallback].filter((t): t is Target => !!t);
  const ordered = [...all.filter((t) => t.account !== avoid), ...all.filter((t) => t.account === avoid)];
  return ordered.find((t) => !(s.quota[t.account]! > Date.now()));
}

async function inParallel<T>(list: T[], width: number, fn: (x: T) => Promise<void>): Promise<void> {
  const queue = [...list]; const errors: unknown[] = [];
  await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) { try { await fn(x); } catch (err) { errors.push(err); } }
  }));
  if (errors.length) throw errors[0];
}

export async function tick(dir: string, injected?: { api: PaperclipApi; model: typeof ask }) {
  const r = read<Runtime | null>(path.join(dir, 'runtime.json'), null);
  if (!r || r.project.access !== 'write' || path.basename(dir) !== r.project.id) throw Error('Invalid project instance');
  const p = r.project;
  const ctrl = control(dir, p.id);
  if (!ctrl.running) return;
  const s = stateOf(dir);
  if (s.finished && s.planned === ctrl.revision) return;
  const save = () => atomic(path.join(dir, 'state.json'), s);
  // A studio-layout game writes every step to ROOT/Reports (this process loads no config, so register it from the runtime).
  if (r.reports) setReportDir(p.id, r.reports);
  const dataDir = r.data ?? dir;
  const step = (kind: 'cto' | 'milestones' | 'ops', title: string, body: string) => { try { writeStepReport(dataDir, p.id, kind, title, body, { area: kind === 'ops' ? 'ops' : kind === 'cto' ? 'task' : 'gate', actor: 'Studio dispatcher' }); } catch { /* a report never blocks work */ } };
  // Breaker: the dispatcher pauses the project itself, pauses its agents and says why. The Client resumes with Start.
  const autoPause = async (why: string) => {
    const latest = control(dir, p.id);
    latest.running = false;
    atomic(path.join(dir, 'control.json'), latest);
    s.autoPaused = why;
    try {
      const company = (await list<{id: string; name: string}>('/companies','companies')).find((c) => c.name === r.studio.company.name);
      if (company) {
        const mine = (await list<Agent>('/companies/' + company.id + '/agents','agents')).filter((a) => a.metadata?.studio?.project === p.id && !['paused','terminated'].includes(a.status));
        for (const a of mine) await api.request('POST', '/agents/' + a.id + '/pause', {});
        latest.pausedAgents = [...new Set([...latest.pausedAgents, ...mine.map((a) => a.id)])];
        atomic(path.join(dir, 'control.json'), latest);
      }
    } catch { /* pausing agents is best effort; the dispatcher is stopped either way */ }
    log('AUTO-PAUSED · ' + why);
    step('ops', 'Auto-paused: ' + why.slice(0, 80), why + '\n\nThe same error repeated ' + BREAKER.project + ' times in a row, so the dispatcher stopped instead of looping. Fix the cause, then press Start.');
  };
  const projectFault = async (text: string) => {
    s.streak = bump(s.streak, text);
    if ((s.streak?.count ?? 0) >= BREAKER.project) { const why = text.slice(0, 600); s.streak = undefined; await autoPause(why); }
  };
  const log = (msg: string) => { addLog(s, secretFree(msg)); save(); };
  // Milestones go to the report the web console shows (${DATA}\reports\<project>\CHANGES.md).
  const note = (area: 'task' | 'ops' | 'gate' | 'merge', action: string, details?: string[]) => {
    try { recordChange(r.data ?? dir, p.id, { at: new Date(), actor: 'Studio dispatcher', area, action: secretFree(action), details }); } catch { /* the report never blocks work */ }
  };
  const runtimeHash = hash(r);
  const guard = () => {
    const latest = control(dir, p.id);
    if (!latest.running || latest.revision !== ctrl.revision) throw Error('Paused or Client input changed');
    if (hash(read(path.join(dir, 'runtime.json'), null)) !== runtimeHash) throw Error('Routing changed. Refreshing on next tick.');
  };
  const api = injected?.api ?? new PaperclipClient(r.api);
  const list = async <T>(url: string, key: string) => asList<T>(await api.request('GET',url), key);
  const patch = async (issue: Issue, body: object) => { guard(); await api.request('PATCH','/issues/' + issue.id,body); };
  // Reassigning a card to the same agent does not start a run, so ask for one.
  // Run budget: a card gets at most RUN_CAP agent runs. Past that it is parked until the Client sends a new intent, so one broken card cannot burn the quota.
  const RUN_CAP = 8;
  const maxPerHour = p.flow?.maxRunsPerHour ?? 40;
  const itemOf = (issueId: string) => Object.entries(s.issued).find(([, id]) => id === issueId)?.[0];
  const wake = async (agent: string, issue: Issue) => {
    const hour = hourBudget(s.runLog, maxPerHour);
    s.runLog = hour.log;
    if (!hour.allowed) {
      log('Run budget · ' + maxPerHour + ' runs in the last hour reached; ' + issue.identifier + ' waits (flow.maxRunsPerHour)');
      return;
    }
    s.runLog.push(Date.now());
    const budget = s.tasks[issue.id];
    if (budget) {
      budget.runs = (budget.runs ?? 0) + 1;
      if (budget.runs > RUN_CAP) {
        budget.parkedAt = ctrl.revision; budget.parkedOn = Date.now();
        log(issue.identifier + ' · parked after ' + RUN_CAP + ' runs (no more paid runs until a new Client intent)');
        note('ops', issue.identifier + ' parked after ' + RUN_CAP + ' runs', [budget.error ?? 'no error recorded']);
        return;
      }
    }
    try {
      const res = await api.request<{ status?: string; reason?: string }>('POST', '/agents/' + agent + '/wakeup', { source: 'on_demand', payload: { issueId: issue.id } });
      // Self-heal a frozen card: Paperclip refuses to wake it (execution_reconciliation_required). After two refusals cancel it and forget it; the backlog item is issued again on the same worktree.
      const ev = s.tasks[issue.id];
      if (res?.status === 'skipped' && /reconciliation/.test(String(res.reason)) && ev) {
        ev.frozen = (ev.frozen ?? 0) + 1;
        if (ev.frozen >= 2) {
          await api.request('PATCH', '/issues/' + issue.id, { status: 'cancelled' });
          for (const [wp, id] of Object.entries(s.issued)) if (id === issue.id) { (s.carry ??= {})[wp] = (s.carry[wp] ?? 0) + (ev.runs ?? 0); delete s.issued[wp]; }
          delete s.tasks[issue.id];
          log(issue.identifier + ' · frozen card reset (execution_reconciliation_required), re-issuing on the same worktree');
        }
      }
    }
    catch (err) { log(issue.identifier + ' wakeup: ' + describe(err)); }
  };
  // The provider's own words give the exact reset: "resets in 28h54m45s" is relative to the failed run, "try again at 8:17 PM" / "resets 12:30pm" is machine-local time. Paperclip's "reported reset at <ISO>" is not used, it has misread local times as UTC.
  const cool = (account: string, time: number, text = '') => {
    const exact = resetFrom(text, time);
    const until = exact ? exact + 60_000 : time + 5 * 60_000;
    if (until > Date.now() && until > (s.quota[account] ?? 0)) {
      s.quota[account] = until;
      const when = new Date(until).toString().slice(0, 24);
      log(account + ' quota · ' + (exact ? 'resets at ' + when + ' (from the provider message)' : 'no reset time in the message, probing again at ' + when));
      note('ops', account + ' out of quota, work moves to the fallback', [(exact ? 'resets ' : 'probe ') + when]);
    }
  };
  // A quota error waits for the reset; a "down" error (CLI missing, signed out, bad key) takes the account out for
  // BREAKER.downMinutes and the next try goes straight to the fallback. Anything else is the caller's error.
  const takeDown = (account: string, text: string) => {
    s.quota[account] = Date.now() + BREAKER.downMinutes * 60_000;
    (s.down ??= {})[account] = text.slice(0, 300);
    log(account + ' unavailable (' + text.replace(/\s+/g, ' ').slice(0, 160) + ') · out for ' + BREAKER.downMinutes + ' min, using the fallback');
    note('ops', account + ' unavailable, work moves to the fallback', [text.slice(0, 300)]);
  };
  const request: Request = async (role, prompt, cwd, images, avoid) => {
    let last = '';
    for (let n = 0; n < 3; n++) {
      guard();
      const target = choose(r, s, role, avoid);
      if (!target) break;
      const account = r.accounts.accounts[target.account]!;
      s.busy = role;
      log(role + ' · ' + target.account + ' / ' + target.model);
      if (avoid && target.account === avoid) {
        // Only the author's own account is available: the work goes on, but it is recorded as self-reviewed so an independent account rechecks it when one is back.
        log('SELF-REVIEW · ' + role + ' ran on the author account ' + avoid + '; independent recheck pending');
        note('ops', 'Self-reviewed: ' + role + ' on ' + avoid, ['An independent account must recheck this once another account is available']);
      }
      try {
        const result = await (injected?.model ?? ask)(target, account, prompt, cwd, images);
        s.tokens[target.account] = (s.tokens[target.account] ?? 0) + (result.tokens || 0);
        return result;
      } catch (err) {
        last = String(err);
        const kind = classifyError(last);
        if (kind === 'other') throw err;
        if (kind === 'quota') cool(target.account, Date.now(), last);
        else takeDown(target.account, last);
      } finally { delete s.busy; save(); }
    }
    throw Error('No available route for ' + role + (last ? ' (last error: ' + last.replace(/\s+/g, ' ').slice(0, 300) + ')' : ' (every account for it is out: quota or not signed in)'));
  };
  try {
    const company = (await list<{id: string; name: string}>('/companies','companies')).find((c) => c.name === r.studio.company.name);
    if (!company) throw Error('Missing Paperclip company');
    const root = '/companies/' + company.id;
    const projects = (await list<{id: string; name: string}>(root + '/projects','projects')).filter((x) => x.name === p.name);
    if (projects.length !== 1) throw Error('Expected one matching Paperclip project');
    const pid = projects[0]!.id;
    const [all, rows, runs] = await Promise.all([
      list<Agent>(root + '/agents','agents'), list<Issue>(root + '/issues?projectId=' + pid + '&limit=500','issues'),
      list<Run>(root + '/heartbeat-runs?limit=100','runs'),
    ]);
    const agents = all.filter((a) => a.metadata?.studio?.project === p.id && a.status !== 'terminated');
    const issues = rows.filter((i) => i.projectId === pid && i.status !== 'cancelled');
    const find = (id?: string) => agents.find((a) => a.id === id);
    const seen = s.seen ??= [];
    for (const run of runs.slice().reverse()) {
      const owner = find(run.agentId)?.metadata?.studio;
      if (!owner || seen.includes(run.id) || ['queued','running'].includes(run.status)) continue;
      seen.push(run.id);
      const account = s.tasks[run.issueId]?.account ?? owner.account?.id;
      if (account && quotaError.test([run.error, run.status === 'failed' && run.stderrExcerpt, run.status === 'failed' && run.stdoutExcerpt?.slice(-800)].join(' '))) {
        cool(account, Date.parse(run.createdAt), [run.error, run.stderrExcerpt, run.stdoutExcerpt?.slice(-800)].join(' '));
      }
    }
    s.seen = seen.slice(-300);
    delete s.gate;
    if (s.finished && ctrl.revision !== s.planned) {
      s.finished = false;
      s.reviewed = s.reviewed.filter((n) => n !== 5);
    }
    const inputs = readBrief(dir, p);
    if (!inputs.brief.trim() || !inputs.gdd.trim()) throw Error('Incomplete project input. Waiting for brief and GDD.');
    if (p.flow?.inputCheck === 'strict') {
      const missing = describeMissing(checkInput(inputs));
      if (missing.length) throw Error('Incomplete project input: ' + missing.join(' | '));
    }
    const brief = JSON.stringify({ ...inputs, intent: ctrl.messages.slice(-10) });
    let items = loadItems(p.repo);
    for (const x of items) {
      const existing = issues.find((i) => i.title.startsWith('[' + x.id + '] '));
      if (existing) s.issued[x.id] ??= existing.id;
    }
    if (!s.retryAt || s.retryAt <= Date.now() || ctrl.revision !== s.attempted) {
      try {
        s.attempted = ctrl.revision;
        const closed = s.reviewed.length, planBefore = s.planned;
        items = await plan(r, s, ctrl, brief, issues, items, request, guard);
        if (s.reviewed.length > closed) note('gate', 'Phase ' + s.reviewed.at(-1) + ' accepted by the CTO', [s.finished ? 'Release ready' : 'Now in phase ' + s.phase]);
        if (s.planned !== planBefore) step('cto', 'CTO plan r' + s.planned + ': ' + items.length + ' items, phase ' + s.phase, [
          '## Reply', s.responses.at(-1)?.text ?? '', '', '## Items (phase ' + s.phase + ' in full)', '| Id | Phase | Lane | Priority | Title | After |', '|---|---|---|---|---|---|',
          ...items.map((x) => `| ${x.id} | ${x.phase} | ${x.department} | ${x.priority} | ${x.title.replace(/\|/g, '/')} | ${x.after.join(', ')} |`),
        ].join('\n'));
        delete s.error; delete s.retryAt; delete s.streak;
        save();
      } catch (err) {
        s.error = secretFree(describe(err)); s.retryAt = Date.now() + retry;
        log('CTO · ' + s.error);
        await projectFault('CTO planning: ' + s.error);
        if (!control(dir, p.id).running) return;
      }
    }
    guard();
    // A pending request invalidates prior checks even when the new plan failed or is retrying.
    if (s.planned !== ctrl.revision) return;
    // Sync changed routes before waking anyone. Keep the same department and workspace during a failover.
    const routes = { ...r.routes };
    for (const [key, route] of Object.entries(routes)) {
      const target = choose(r, s, key);
      if (target) routes[key] = { ...route, ...target, effort: target.effort };
    }
    const signature = hash([routes, r.accounts, s.phase, r.routes]);
    const workerTarget = (dept: string) => {
      const t = choose(r, s, dept);
      return t?.account === routes[dept]?.account ? t : undefined;
    };
    if (s.synced !== signature) {
      guard();
      const sync = await seedCompany(api, r.studio, r.accounts, { ...p, routes }, { allowedRoots: [r.projectsRoot, path.dirname(p.repo)], deniedPaths: r.studio.readOnlyReferences }, { readyTimeoutMs: 1000 });
      if (sync.plan.problems.length) throw Error(sync.plan.problems.join(', '));
      s.synced = signature;
      save();
    }
    const suspended = s.suspended ??= [];
    const busy = new Set(runs.filter((x) => ['running','queued'].includes(x.status)).map((x) => x.agentId));
    const resume = async (a: Agent) => {
      if (a.status === 'paused' && (suspended.includes(a.id) || ctrl.pausedAgents.includes(a.id))) {
        guard();
        await api.request('POST', '/agents/' + a.id + '/resume', {});
        a.status = 'idle';
        if (suspended.includes(a.id)) suspended.splice(suspended.indexOf(a.id), 1);
      }
      return a.status !== 'paused';
    };
    for (const a of agents) {
      const role = a.metadata!.studio!.department;
      if (choose(r, s, role) || a.status === 'paused' || busy.has(a.id)) continue;
      guard();
      await api.request('POST','/agents/' + a.id + '/pause',{});
      a.status = 'paused';
      if (!suspended.includes(a.id)) suspended.push(a.id);
      save();
    }
    // Cards are worked in parallel (4 at a time): QA queues on the Unity lock, merges are serialised in workspace.ts.
    // Width follows the quota: one more card than there are live accounts (max 4), so a nearly empty quota is not drained 4 ways at once.
    const liveAccounts = Object.keys(r.accounts.accounts).filter((a) => (s.quota[a] ?? 0) <= Date.now()).length;
    await inParallel(issues, Math.max(1, Math.min(4, liveAccounts + 1)), async (row) => {
      const e: Evidence = s.tasks[row.id] ??= { identifier: row.identifier };
      if (e.merged) {
        if (row.status === 'in_review') await patch(row, { status: 'done', comment: 'Merged ' + e.merged });
        return;
      }
      if (ctrl.hold?.includes(row.identifier)) return; // held by the Client from the console
      if (e.parkedAt !== undefined) {
        const released = (ctrl.unpark?.[row.identifier] ?? 0) > (e.parkedOn ?? 0);
        if (e.parkedAt === ctrl.revision && !released) return;
        delete e.parkedAt; delete e.parkedOn; delete e.parkedWhy; e.runs = 0; e.reviewFails = 0;
      }
      if (e.retryAt && e.retryAt > Date.now()) return;
      const authorizeRetry = (route: Target) => {
        if (r.accounts.accounts[route.account]?.kind !== 'api_key') return true;
        const key = hash([row.id, route, e.lastRun, e.retries, e.head, ctrl.revision]);
        if (ctrl.grants.includes(key)) return true;
        s.gate ??= { key, title: 'Allow paid retry for ' + row.identifier + ' on ' + route.account };
        return false;
      };
      const recover = async () => {
        if ((e.retries ?? 0) < 4) return '';
        const attempt = hash([e.head, e.lastRun, ctrl.revision, e.checks?.digest]);
        if (e.recovery === attempt) throw Error('Waiting for revised work or a new Client intent');
        const guidance = await request('cto', [
          'Unblock this task. Give a short, concrete alternate approach in the existing worktree.',
          'Preserve the acceptance criteria. Never approve bypassing review, payment or publication gates.',
          row.title, row.description, e.error, brief,
        ].join('\n'), p.repo);
        e.recovery = attempt;
        e.retries = 0;
        return guidance.text.slice(0,1800);
      };
      try {
        const reviewable = ['done','in_review'].includes(row.status) || (row.status === 'blocked' && !!e.cwd && (() => { try { return aheadOfBase(e.cwd!, p.baseBranch) } catch { return false } })());
        const item = items.find((x) => s.issued[x.id] === row.id);
        const worker = find(e.worker ?? row.executionState?.returnAssignee?.agentId ?? row.assigneeAgentId);
        const dept = item?.department ?? e.department ?? worker?.metadata?.studio?.department;
        if (e.direction && !e.direction.sent) {
          const d = e.direction;
          if (!worker || busy.has(worker.id) || worker.status === 'running' || !dept) return;
          const target = workerTarget(dept);
          if (!target || !authorizeRetry(target)) return;
          if (!e.cwd || !e.branch || !path.relative(e.cwd,p.repo) || e.branch === p.baseBranch || currentBranch(e.cwd) !== e.branch) throw Error('Verify workspace before redirecting');
          if (!await resume(worker)) return;
          d.priorHead = realGit(e.cwd, ['rev-parse','HEAD']);
          const marker = '[CTO revision ' + d.revision + ']';
          const notes = await list<{body: string}>('/issues/' + row.id + '/comments','comments');
          if (!notes.some((x) => x.body?.startsWith(marker))) {
            await patch(row, { status:'in_progress', assigneeUserId:null, assigneeAgentId:worker.id,
              assigneeAdapterOverrides: { useProjectWorkspace:false, adapterConfig:{ cwd:e.cwd } },
              comment: marker + ' Continue in this worktree. Preserve prior work and commit the updated result. No spending or publication.\n' + d.text });
          }
          d.sent = true;
          e.account = target.account;
          e.retries = 0;
          e.lastRun = runs.find((x) => x.issueId === row.id && x.agentId === worker.id)?.id;
          delete e.error;
          await wake(worker.id, row);
          log(row.identifier + ' · sent CTO revision ' + d.revision);
          return;
        }
        if (!reviewable) {
          if (!worker || !dept || busy.has(worker.id)) return;
          if (!e.cwd && !item) {
            const full = await api.request<Issue>('GET','/issues/' + row.id);
            const notes = await list<{body: string}>('/issues/' + row.id + '/comments','comments');
            Object.assign(e, locate(r, full, notes.map((x) => x.body).join('\n'), e));
          }
          const route = workerTarget(dept);
          if (!route) return;
          if (!e.cwd || !e.branch || e.branch === p.baseBranch || !path.relative(e.cwd,p.repo) || !existsSync(e.cwd)) {
            // Self-heal: the worktree is gone, so this card can never resume. Cancel it and forget it; the backlog item is issued again with a fresh worktree on the next tick.
            await patch(row, { status: 'cancelled', comment: 'Workspace missing. Cancelled; the backlog item is re-issued automatically.' });
            if (item) { (s.carry ??= {})[item.id] = (s.carry[item.id] ?? 0) + (e.runs ?? 0); delete s.issued[item.id]; }
            delete s.tasks[row.id];
            log(row.identifier + ' · stuck card reset (workspace missing), re-issuing');
            return;
          }
          const last = runs.find((run) => run.issueId === row.id && run.agentId === worker.id);
          const failed = last && ['failed','cancelled','timed_out'].includes(last.status) && last.id !== e.lastRun;
          // An idle worker with no live run on an in_progress card is a stall (its run was cancelled by a limit or a pause): wake it again.
          const stalled = worker.status === 'idle' && Date.now() > (e.retryAt ?? 0) &&
            !runs.some((run) => run.issueId === row.id && ['queued','running','scheduled_retry'].includes(run.status));
          if (!failed && !stalled && row.status !== 'blocked' && worker.status !== 'paused') return;
          const guidance = stalled && !failed ? '' : await recover();
          if (!workerTarget(dept) || !authorizeRetry(route) || !(await resume(worker))) return;
          e.account = route.account; e.lastRun = last?.id; e.retries = (e.retries ?? 0) + 1; e.retryAt = Date.now() + retry;
          await patch(row, { status: 'in_progress', assigneeUserId: null, assigneeAgentId: worker.id, ...(e.cwd ? { assigneeAdapterOverrides: { useProjectWorkspace: false, adapterConfig: { cwd: e.cwd } } } : {}), comment: 'Continue in the existing task worktree ' + (e.cwd ?? '') + '. Preserve completed work. Resolve outstanding findings and commit. ' + guidance });
          await wake(worker.id, row);
          log(row.identifier + ' resumed on ' + route.account);
          return;
        }
        const full = await api.request<Issue>('GET','/issues/' + row.id);
        if (full.projectId !== pid || full.status !== row.status) return;
        const comments = await list<{body: string}>('/issues/' + row.id + '/comments','comments');
        Object.assign(e, locate(r, full, comments.map((x) => x.body).join('\n'), e));
        if (!e.merged) {
          if (e.direction?.priorHead && e.head === e.direction.priorHead) throw new Correction('Commit the requested CTO changes. ' + e.direction.text);
          const requirements = e.direction ? brief + '\nLatest CTO instruction for this work: ' + e.direction.text : brief;
          await checkAndMerge(r, full, e, requirements, request, save, guard, [...(item?.labels ?? []), ...(full.labels ?? []).map((l) => l.name)]);
          if (row.status !== 'done') await patch(row, { status: 'done', comment: 'Independent review and QA passed. ' + (e.checks?.cto ? 'CTO approved L2. ' : '') + 'Merged ' + e.merged });
        }
        delete e.error;
        log(row.identifier + ' integrated ' + e.merged);
        recordChange(r.data ?? dir, p.id, { at: new Date(), actor: 'CTO Agent', action: row.identifier + ' integrated ' + e.merged, area: 'merge', details: e.files });
      } catch (err) {
        e.error = secretFree(describe(err)); e.retryAt = Date.now() + retry;
        // Parked: a review failed twice, or the same error came back BREAKER.card times. No more runs until a new Client intent.
        const park = (why: string) => {
          e.parkedAt = ctrl.revision; e.parkedOn = Date.now(); e.parkedWhy = why;
          log(row.identifier + ' · PARKED · ' + why.slice(0, 300));
          step('ops', row.identifier + ' parked', why + '\n\nThe card gets no more runs until the Client sends a new message or input (that unparks every card).');
        };
        if (err instanceof Park) { park(String(err.message)); return; }
        e.streak = bump(e.streak, e.error);
        if ((e.streak?.count ?? 0) >= BREAKER.card) { park('same error ' + BREAKER.card + ' times in a row: ' + e.error); e.streak = undefined; return; }
        if (err instanceof Correction) {
          const guidance = await recover();
          const worker = find(e.worker ?? row.executionState?.returnAssignee?.agentId);
          const target = worker && workerTarget(worker.metadata!.studio!.department);
          if (worker && target && authorizeRetry(target) && await resume(worker)) {
            e.account = target.account;
            e.retries = (e.retries ?? 0) + 1;
            await patch(row, { status: 'in_progress', assigneeUserId: null, assigneeAgentId: worker.id, comment: 'Revise this worktree and commit. ' + e.error + '\n' + guidance });
            await wake(worker.id, row);
          }
        }
        log(row.identifier + ' · ' + e.error);
      }
    });
    const ms = p.milestone;
    const readyItems = () => items.filter((t) => t.phase === s.phase && !s.issued[t.id] && t.after.every((id) => completed(s, id)));
    if (ms && choose(r, s, 'cto')) {
      const due = !s.milestone || Date.now() - s.milestone.at > ms.everyMinutes * 60_000;
      const focusDone = !!s.focus?.length && s.focus.every((id) => completed(s, id));
      if (due || focusDone) {
        try {
          guard();
          const head = realGit(p.repo, ['rev-parse', p.baseBranch]);
          let ok = s.milestone?.head === head ? s.milestone.ok : false;
          let text = s.milestone?.head === head ? s.milestone.text : 'no playthrough configured';
          if (ms.playthrough && s.milestone?.head !== head) {
            const started = Date.now();
            try {
              const res = await promisify(exec)(ms.playthrough.command, { cwd: p.repo, windowsHide: true, timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
              ok = true; text = 'PASS\n' + (res.stdout + res.stderr).slice(-1500);
            } catch (err) { ok = false; text = 'FAIL\n' + String((err as { stdout?: string }).stdout ?? '').slice(-800) + String(err).slice(-800); }
            if (ok && ms.shots) {
              const dir2 = path.join(p.repo, ms.shots.dir);
              const n = existsSync(dir2) ? readdirSync(dir2).filter((f) => /\.png$/i.test(f) && statSync(path.join(dir2, f)).mtimeMs >= started).length : 0;
              if (n < ms.shots.min) { ok = false; text += '\nOnly ' + n + ' of ' + ms.shots.min + ' required screenshots were captured.'; }
            }
          }
          const ready = readyItems();
          const answer = await request('cto', [
            'You own ONE milestone: ' + ms.name + '. You do not review cards; you pick what gets built next.',
            'Playthrough gate on ' + p.baseBranch + ': ' + (ok ? 'GREEN' : 'RED') + '\n' + text.slice(0, 1800),
            'Ready work items (id | department | priority | title):',
            ...ready.map((x) => x.id + ' | ' + x.department + ' | ' + x.priority + ' | ' + x.title),
            'Choose at most ' + ms.maxFocus + ' ids, from at most 3 departments, that bring the milestone to a playable, screenshot-proven build fastest. Critical path first; documents, planning and polish last.',
            'Reply with ONLY a JSON object: {"focus":["WP-.."],"why":"one sentence"}',
          ].join('\n'), p.repo);
          const m = /\{[\s\S]*\}/.exec(answer.text);
          const parsed = m ? JSON.parse(m[0]) as { focus?: string[]; why?: string } : {};
          const picked = (parsed.focus ?? []).filter((id) => ready.some((x) => x.id === id)).slice(0, ms.maxFocus);
          s.milestone = { at: Date.now(), head, ok, text: text.slice(0, 1500) };
          if (picked.length) s.focus = picked;
          log('Milestone ' + ms.name + ' · gate ' + (ok ? 'GREEN' : 'RED') + ' · focus ' + (s.focus ?? []).join(', '));
          step('milestones', 'Milestone ' + ms.name + ': ' + (ok ? 'GREEN' : 'RED') + ' at ' + head.slice(0, 9), ['Playthrough on ' + p.baseBranch + ' ' + head, '```', text.slice(0, 4000), '```', '',
            'CTO focus: ' + ((s.focus ?? []).join(', ') || 'none'), parsed.why ?? ''].join('\n'));
          note('gate', 'Milestone ' + ms.name + ': playthrough ' + (ok ? 'GREEN' : 'RED'), [(s.focus ?? []).length ? 'CTO focus: ' + (s.focus ?? []).join(', ') : 'no focus chosen', parsed.why ?? '']);
          save();
        } catch (err) { log('Milestone cycle · ' + secretFree(describe(err))); s.milestone = { at: Date.now() - (ms.everyMinutes - 15) * 60_000, head: s.milestone?.head ?? '', ok: false, text: 'cycle failed' }; }
      }
    }
    if (s.planned !== ctrl.revision || s.finished) return;
    const pending = issues.filter((i) => !s.tasks[i.id]?.merged && !['done','in_review'].includes(i.status));
    const occupied = new Set([...busy, ...pending.map((i) => i.assigneeAgentId)]);
    const priority = { critical: 0, high: 1, medium: 2, low: 3 };
    for (const x of readyItems().filter((t) => !ms || !s.focus?.length || s.focus.includes(t.id))
      .sort((a,b) => priority[a.priority] - priority[b.priority])) {
      guard();
      const used = s.carry?.[x.id] ?? 0;
      if (used >= BREAKER.itemRuns) {
        if (!s.log.at(-1)?.includes(x.id + ' not re-issued')) log(x.id + ' not re-issued: it already used ' + used + ' runs on reset cards (BREAKER.itemRuns). Send the CTO a message to retry it.');
        continue;
      }
      const target = workerTarget(x.department);
      if (!target) continue;
      const account = r.accounts.accounts[target.account]!;
      const gate = clientGate(x) ?? (account.kind === 'api_key' ? 'paid' : null);
      const key = hash([x, target.account, ctrl.revision]);
      if (gate && !ctrl.grants.includes(key)) {
        s.gate ??= { key, title: gate + ' · ' + x.title + ' · ' + target.account };
        continue;
      }
      const dept = r.studio.departments.find((d) => d.id === x.department)!;
      const pool = agents.filter((a) => a.metadata?.studio?.department === dept.id);
      const active = agents.filter((a) => occupied.has(a.id));
      const inUse = (a: Agent) => choose(r, s, a.metadata!.studio!.department)?.account;
      if (pool.filter((a) => occupied.has(a.id)).length >= dept.maxConcurrent ||
          active.filter((a) => inUse(a) === target.account).length >= (account.limits?.maxParallel ?? Infinity) ||
          active.filter((a) => r.accounts.accounts[inUse(a) ?? '']?.provider === account.provider).length >= (r.studio.providers[account.provider]?.maxConcurrent ?? 1)) continue;
      const worker = dept.roles.flatMap((role) => pool.filter((a) => a.metadata!.studio!.role === role.id && !occupied.has(a.id)))[0];
      if (!worker || !await resume(worker)) continue;
      const wt = reserve(r, x);
      const role = worker.metadata!.studio!.role;
      const instructions = readFileSync(path.join(dir,'agents',dept.id,role + '.md'),'utf8');
      const lp = p.layout ? layoutPaths(p.layout) : null;
      const description = [x.body, '',
        'Working directory: ' + wt.cwd, 'Use ONLY this pre-created worktree on ' + wt.branch + '. Never switch the base branch (' + p.baseBranch + '), merge, or push.',
        'Client documents: design/MASTER_BRIEF.md and ' + (p.flow?.gdd ?? 'design/gdd/') + ' in the worktree (also ' + path.join(dir, 'input.json') + ').',
        'QA command (must pass before review): ' + p.test.command,
        ...(lp ? ['Shared folders (outside the repo, write only your asset): references ' + lp.references + ' · 3D ' + lp.model3d + ' · animation ' + lp.animation + ' · UI mockups ' + lp.uiDemo + ' · specs ' + lp.uiDetails + ' · screenshots ' + path.join(lp.taskShots, x.id)] : []),
        'DELIVER THE CHANGE, NOT PAPER: change only the files this item needs. Do not create reports, plans, status notes, hand-off or summary files;',
        'write your notes in the issue comment. Every code change has a test; every visual change has a screenshot path in the comment.',
        'When done: commit (message starts with ' + x.id + '), comment the test result and evidence paths, set status to in_review. The studio runs QA, independent review and merge.',
        gate ? 'Client approved only this action: ' + gate : 'Never spend, use paid credits or publish.',
        ...(x.review.length ? ['Review files:', ...x.review.map((f) => '- ' + f)] : []),
        '', 'Role instructions:', instructions].join('\n');
      guard();
      const issued = await api.request<Issue>('POST', root + '/issues', {
        projectId: pid, title: '[' + x.id + '] ' + x.title, description, priority: x.priority, status: 'todo',
        assigneeAgentId: worker.id, executionWorkspaceSettings: { mode: 'agent_default' },
        assigneeAdapterOverrides: { useProjectWorkspace: false, adapterConfig: { cwd: wt.cwd } },
      });
      s.issued[x.id] = issued.id;
      s.tasks[issued.id] = { identifier: issued.identifier, ...wt, worker: worker.id, department: dept.id, account: target.account, runs: used };
      occupied.add(worker.id);
      log('Issued ' + issued.identifier + ' · ' + dept.name + ' · ' + target.account);
      note('task', 'Issued ' + issued.identifier + ' ' + x.title, [dept.name + ' on ' + target.account + ' / ' + target.model]);
    }
  } catch (err) {
    s.error = secretFree(describe(err)); log(s.error);
    await projectFault(s.error);
  } finally { delete s.busy; save(); }
}
