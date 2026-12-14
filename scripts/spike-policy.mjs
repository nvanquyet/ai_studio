#!/usr/bin/env node
// P0.7: does executionPolicy (review stage by another agent, then approval stage by the human CTO) behave as documented?
// Usage: node scripts/spike-policy.mjs [model]   (default model claude-haiku-5-5)
import { mkdirSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:3100/api';
const MODEL = process.argv[2] || 'claude-haiku-5-5';
const SANDBOX = path.resolve('C:/Users/QuyetNV/WorkSpace/Personal/projects/sandbox');
const CTO_USER = 'local-board'; // local_trusted board operator id (seen as responsibleUserId)

async function api(method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) { const e = new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 500)}`); e.status = res.status; throw e; }
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cwdFor = (n) => { const p = path.join(SANDBOX, n); if (!path.resolve(p).startsWith(SANDBOX + path.sep)) throw new Error('outside sandbox'); mkdirSync(p, { recursive: true }); return p; };

const companies = await api('GET', '/companies');
const company = (Array.isArray(companies) ? companies : companies.companies).find((c) => c.name === 'SPIKE-sandbox');
if (!company) throw new Error('run spike-adapter.mjs first (creates SPIKE-sandbox)');

const mk = (name, dir, title) => api('POST', `/companies/${company.id}/agents`, {
  name: `${name}-${Date.now().toString(36)}`, role: 'engineer', title, capabilities: title,
  adapterType: 'claude_local', adapterConfig: { cwd: cwdFor(dir), model: MODEL, timeoutSec: 240, maxTurnsPerRun: 12 },
});
const worker = await mk('PolicyWorker', 'policy-work', 'Worker');
const reviewer = await mk('PolicyReviewer', 'policy-review', 'Reviewer');
console.log('worker', worker.id, 'reviewer', reviewer.id);

const f = path.join(SANDBOX, 'policy-work', 'policy.txt');
if (existsSync(f)) rmSync(f);

const issue = await api('POST', `/companies/${company.id}/issues`, {
  title: `Policy spike ${Date.now().toString(36)}`,
  description: 'Create policy.txt in the working directory containing the word ok, then mark this issue done with a one-line comment. (If you are the REVIEWER of this issue: check that policy.txt exists in ../policy-work and approve with a comment.)',
  status: 'todo', priority: 'low', assigneeAgentId: worker.id,
  executionPolicy: {
    mode: 'normal', commentRequired: true,
    stages: [
      { type: 'review', participants: [{ type: 'agent', agentId: reviewer.id }] },
      { type: 'approval', participants: [{ type: 'user', userId: CTO_USER }] },
    ],
  },
});
const id = issue.id;
console.log('issue', id, 'policy stages:', issue.executionPolicy?.stages?.map((s) => s.type).join(' -> ') ?? '(policy not echoed)');

const t0 = Date.now(); let last = '';
const snap = (i) => ({
  status: i.status, assignee: i.assigneeAgentId === worker.id ? 'worker' : i.assigneeAgentId === reviewer.id ? 'reviewer' : i.assigneeUserId ? `user:${i.assigneeUserId}` : String(i.assigneeAgentId),
  stage: i.executionState?.currentStageType ?? null, exec: i.executionState?.status ?? null,
  participant: i.executionState?.currentParticipant ? (i.executionState.currentParticipant.type + ':' + (i.executionState.currentParticipant.userId ?? (i.executionState.currentParticipant.agentId === reviewer.id ? 'reviewer' : 'worker'))) : null,
});
let waitingForCto = null;
while (Date.now() - t0 < 8 * 60 * 1000) {
  await sleep(6000);
  const cur = await api('GET', `/issues/${id}`);
  const s = snap(cur); const key = JSON.stringify(s);
  if (key !== last) { console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, key); last = key; }
  if (s.stage === 'approval' && s.exec === 'pending' && s.participant?.startsWith('user:')) { waitingForCto = s; break; }
  if (s.status === 'done') break;
}
const result = { fileCreated: existsSync(f), reachedCtoApproval: !!waitingForCto, agentMarkedDoneButNotDone: null, finalStatus: null, approvedByBoard: false, workerRejectedWhenAdvancing: null };

if (waitingForCto) {
  // The issue is parked on the human CTO stage and not done. Now decide as the board operator (the current participant).
  const before = await api('GET', `/issues/${id}`);
  result.agentMarkedDoneButNotDone = before.status !== 'done';
  await api('PATCH', `/issues/${id}`, { status: 'done', comment: 'CTO approval: ok' });
  const fin = await api('GET', `/issues/${id}`);
  result.finalStatus = fin.status; result.approvedByBoard = fin.status === 'done';
}
console.log('RESULT ' + JSON.stringify(result));
process.exit(result.reachedCtoApproval ? 0 : 1);
