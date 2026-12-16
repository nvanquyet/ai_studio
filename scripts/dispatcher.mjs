// Keeps the studio flowing without a person: unblocks stuck issues, returns them to their worker, merges approved branches.
// Usage: node scripts/dispatcher.mjs <companyId> <projectRepo> [--once]
// L2 changes (design/gdd, design/art-bible, docs/architecture, ProjectSettings) are never merged here.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scheduleReviews } from './reviews.mjs';

const [company, repo] = process.argv.slice(2);
const api = process.env.PAPERCLIP_API_URL ?? 'http://localhost:3100';
const L2 = /^(design\/gdd|design\/art-bible|docs\/architecture|UNITY_PROJECT_BLINDSHIFT\/ProjectSettings)\//;
const MAX_UNBLOCKS = 4;
const MAX_OPEN = 12;
const PROJECT = process.env.STUDIO_PROJECT ?? 'deck-of-fools';
const dataDir = path.join(import.meta.dirname, '..', 'data');
const stateFile = path.join(dataDir, 'dispatcher.json');
mkdirSync(dataDir, { recursive: true });
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { worker: {}, unblocks: {}, merged: {} };
state.issued ??= {};

const log = (msg) => { const line = `${new Date().toISOString()} ${msg}`; console.log(line); appendFileSync(path.join(dataDir, 'dispatcher.log'), line + '\n'); };
const call = async (method, url, body) => {
  const r = await fetch(`${api}/api${url}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status}`);
  return r.json();
};
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Hard rules of docs/unity-standards.md that a machine can check: added runtime lines that build UI from code. */
const BANNED = /^\+(?!\+\+).*(\bOnGUI\s*\(|\bGUILayout\.|new GameObject\s*\(|CreatePrimitive\s*\()/m;
const violates = (range) => BANNED.test(git('diff', '-U0', range, '--', 'UNITY_PROJECT_BLINDSHIFT/Assets/_GAME/Scripts', ':(exclude)*/Editor/*', ':(exclude)*/Tests/*'));

/** Creates the next issues from production/backlog.json, and asks the Producer to plan more when it runs dry. */
async function feed(issues) {
  const file = path.join(repo, 'production', 'backlog.json');
  const open = issues.filter((i) => !['done', 'cancelled'].includes(i.status));
  if (open.length >= MAX_OPEN) return;
  const items = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).items ?? [] : [];
  const done = new Set(items.filter((x) => issues.some((i) => i.status === 'done' && i.title.startsWith(`[${x.id}]`))).map((x) => x.id));
  const ready = items.filter((x) => !state.issued[x.id] && (x.after ?? []).every((a) => done.has(a)));
  for (const x of ready.slice(0, MAX_OPEN - open.length)) create(x);
  const waiting = items.filter((x) => !state.issued[x.id]).length;
  const planning = open.some((i) => i.title.startsWith('[PLAN-'));
  if (waiting < 3 && !planning) {
    state.plans = (state.plans ?? 0) + 1;
    create({ id: `PLAN-${state.plans}`, department: 'pmo', priority: 'high', title: 'Plan the next work packages into production/backlog.json', labels: 'planning',
      body: `Read the GDD (docs/gdd-deck-of-fools.source.txt), design/MASTER_BRIEF.md, docs/unity-standards.md, production/phase1-plan.md, design/art-bible, design/ux, the current issues and what is really in UNITY_PROJECT_BLINDSHIFT/Assets/_GAME. Append to production/backlog.json the next 10-15 work packages toward the finished game, as {"items":[{"id":"GF-001","department":"engineering|design|art-2d|art-3d|animation|tech-art|qa|security|devops","priority":"high|medium|low","title":"...","labels":"feature","after":["ids that must be done first"],"body":"goal, exact files, measurable acceptance criteria and the evidence required","review":["repo paths to review"]}]}. Never remove or renumber existing items. Each item is one agent session.`,
      review: ['production/backlog.json'] });
  }
}

function create(x) {
  const branch = `task/${x.id.toLowerCase()}`;
  const spec = path.join(dataDir, `issue-${x.id}.md`);
  writeFileSync(spec, `${x.body}\n\nRules: follow design/MASTER_BRIEF.md and docs/unity-standards.md. Work in your own git worktree: git worktree add .claude/worktrees/${x.id.toLowerCase()} -b ${branch} master . Never switch the branch of the main checkout. Commit, comment the evidence and what is not done, then hand to review.\n\nReview files:\n${(x.review ?? []).map((f) => `- ${f}`).join('\n')}\n`);
  const core = path.join(import.meta.dirname, '..', 'packages', 'core');
  try {
    execFileSync(process.execPath, [path.join(core, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli/intake.ts', '--project', PROJECT, '--department', x.department, '--priority', x.priority ?? 'medium', '--title', `[${x.id}] ${x.title}`, '--labels', x.labels ?? 'feature', '--file', spec, '--plain-title'], { cwd: core, stdio: 'pipe' });
    state.issued[x.id] = true;
    log(`created ${x.id} for ${x.department}: ${x.title}`);
  } catch (e) { log(`${x.id}: intake failed: ${String(e.stderr ?? e.message).slice(-300)}`); state.issued[x.id] = 'failed'; }
}

async function tick() {
  const agents = await call('GET', `/companies/${company}/agents`);
  const reviewer = agents.find((a) => a.name.startsWith('Independent Review'))?.id;
  const issues = await call('GET', `/companies/${company}/issues`);
  // A provider that ran out of quota says so in its failed runs: do not burn retries until it refills.
  const runs = await call('GET', `/companies/${company}/heartbeat-runs`);
  const outOfQuota = runs.slice(0, 20).some((r) => /session limit|usage limit|quota|rate limit/i.test(r.error ?? '') && Date.now() - Date.parse(r.createdAt) < 30 * 60_000);
  for (const i of issues) {
    if (i.assigneeAgentId && i.assigneeAgentId !== reviewer) state.worker[i.id] = i.assigneeAgentId;

    if (i.status === 'blocked' && !outOfQuota) {
      const n = state.unblocks[i.id] ?? 0;
      const worker = state.worker[i.id];
      if (n >= MAX_UNBLOCKS || !worker) { if (n === MAX_UNBLOCKS) { log(`${i.identifier}: still blocked after ${n} tries, needs the orchestrator`); state.unblocks[i.id] = n + 1; } continue; }
      await call('PATCH', `/issues/${i.id}`, { assigneeAgentId: worker, status: 'in_progress', comment: '[Dispatcher] Unblocked. Fix every finding of the latest review (read the newest comments), commit, then hand back for review.' });
      state.unblocks[i.id] = n + 1;
      log(`${i.identifier}: unblocked (${n + 1}/${MAX_UNBLOCKS})`);
    }

    if (i.status === 'done' && !state.merged[i.id]) {
      const full = await call('GET', `/issues/${i.id}`);
      const branch = /-b (task\/[\w./-]+)/.exec(full.description ?? '')?.[1];
      if (!branch) { state.merged[i.id] = 'no-branch'; continue; }
      try {
        if (git('branch', '--show-current') !== 'master') { log(`${i.identifier}: main checkout is not on master, merge later`); continue; }
        const files = git('diff', '--name-only', `master...${branch}`).split('\n').filter(Boolean);
        if (files.some((f) => L2.test(f))) { log(`${i.identifier}: ${branch} touches L2 paths, waits for the orchestrator`); state.merged[i.id] = 'l2'; continue; }
        if (violates(`master...${branch}`)) {
          await call('PATCH', `/issues/${i.id}`, { status: 'in_progress', comment: '[Dispatcher] Not merged: the branch adds OnGUI/GUILayout/new GameObject/CreatePrimitive in runtime scripts, forbidden by docs/unity-standards.md section 2. Rebuild it as authored prefabs.' });
          log(`${i.identifier}: rejected, runtime-built UI`);
          continue;
        }
        try { git('merge', '--no-ff', branch, '-m', `merge: ${i.title} (${i.identifier})`); } catch (e) { try { git('merge', '--abort'); } catch { /* nothing to abort */ } throw e; }
        git('push', '-q', 'origin', 'master');
        state.merged[i.id] = 'merged';
        log(`${i.identifier}: merged ${branch} and pushed`);
      } catch (e) { log(`${i.identifier}: merge failed: ${String(e.stderr ?? e.message).slice(0, 200)}`); state.merged[i.id] = 'failed'; }
    }
  }
  // Reviews run here, in parallel and with fail-over; the Paperclip reviewer agent stays paused.
  state.rounds ??= {};
  const queue = [];
  for (const i of issues.filter((x) => x.status === 'in_review' && (state.rounds[x.id] ?? 0) < 4)) queue.push(await call('GET', `/issues/${i.id}`));
  const provider = (i) => (agents.find((a) => a.id === state.worker[i.id])?.adapterType === 'codex_local' ? 'openai' : 'anthropic');
  scheduleReviews({ issues: queue, workerProvider: provider, repo, log, onVerdict: async (i, verdict, body) => {
    if (verdict === 'unknown') { log(`${i.identifier}: no verdict line, will retry`); return; }
    const pass = verdict === 'pass';
    if (!pass) state.rounds[i.id] = (state.rounds[i.id] ?? 0) + 1;
    await call('PATCH', `/issues/${i.id}`, pass ? { status: 'done', comment: body } : { status: 'in_progress', assigneeAgentId: state.worker[i.id] ?? null, comment: body });
    log(`${i.identifier}: ${verdict}${state.rounds[i.id] >= 4 ? ' (4th rejection: needs the CTO)' : ''}`);
  } });

  // Claude out of quota: hand its open work to the Codex engineers so the line keeps moving.
  if (outOfQuota) {
    const codex = agents.filter((a) => a.adapterType === 'codex_local' && a.status !== 'paused');
    let n = 0;
    for (const i of issues.filter((x) => x.status === 'in_progress' || x.status === 'blocked')) {
      const owner = agents.find((a) => a.id === i.assigneeAgentId);
      if (owner?.adapterType !== 'claude_local' || !codex.length) continue;
      await call('PATCH', `/issues/${i.id}`, { assigneeAgentId: codex[n++ % codex.length].id, status: 'in_progress', comment: '[Dispatcher] Claude quota is exhausted: a Codex agent continues from the branch and the comments.' });
      log(`${i.identifier}: failed over to Codex`);
    }
  }
  if (!outOfQuota) await feed(issues);
  const count = (s) => issues.filter((i) => i.status === s).length;
  writeFileSync(stateFile, JSON.stringify(state, null, 1));
  return `open: in_progress=${count('in_progress')} in_review=${count('in_review')} blocked=${count('blocked')} done=${count('done')}`;
}

let last = '';
for (;;) {
  try { const s = await tick(); if (s !== last) { log(s); last = s; } } catch (e) { log(`tick failed: ${e.message}`); }
  if (process.argv.includes('--once')) break;
  await new Promise((r) => setTimeout(r, 60_000));
}
