#!/usr/bin/env node
// Cancels live runs and open issues in the throw-away SPIKE-sandbox company, then archives it. Touches nothing else.
const BASE = 'http://127.0.0.1:3100/api';
const api = async (m, r, b) => { const res = await fetch(BASE + r, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const t = await res.text(); return { ok: res.ok, status: res.status, json: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : null }; };
const list = (j, k) => Array.isArray(j) ? j : (j?.[k] ?? j?.items ?? []);
const cs = list((await api('GET', '/companies')).json, 'companies');
const c = cs.find((x) => x.name === 'SPIKE-sandbox');
if (!c) { console.log('no SPIKE-sandbox company'); process.exit(0); }
const runs = list((await api('GET', `/companies/${c.id}/heartbeat-runs?limit=200`)).json, 'runs');
let cancelledRuns = 0;
for (const r of runs.filter((r) => ['running', 'queued', 'scheduled_retry'].includes(r.status))) {
  const res = await api('POST', `/heartbeat-runs/${r.id}/cancel`, {});
  console.log('cancel run', r.id.slice(0, 8), r.status, '->', res.status);
  if (res.ok) cancelledRuns++;
}
const issues = list((await api('GET', `/companies/${c.id}/issues?limit=200`)).json, 'issues');
let cancelledIssues = 0;
for (const i of issues.filter((i) => !['done', 'cancelled'].includes(i.status))) {
  const res = await api('PATCH', `/issues/${i.id}`, { status: 'cancelled', comment: 'Spike cleanup' });
  console.log('cancel issue', i.identifier, i.status, '->', res.status);
  if (res.ok) cancelledIssues++;
}
const agents = list((await api('GET', `/companies/${c.id}/agents`)).json, 'agents');
for (const a of agents.filter((a) => a.status !== 'paused')) await api('POST', `/agents/${a.id}/pause`, {});
const arch = await api('POST', `/companies/${c.id}/archive`, {});
console.log(JSON.stringify({ cancelledRuns, cancelledIssues, agentsPaused: agents.length, archiveStatus: arch.status }));
