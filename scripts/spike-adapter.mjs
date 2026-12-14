#!/usr/bin/env node
// P0.4 adapter smoke test: one agent, one issue ("write hello.txt"), poll until it settles.
// Usage: node scripts/spike-adapter.mjs <adapterType> [model] [--base http://127.0.0.1:3100]
// Example: node scripts/spike-adapter.mjs claude_local claude-haiku-5-5
// Safe by design: the agent cwd is always under Personal\projects\sandbox\<adapter>.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const baseArg = process.argv.find((a) => a.startsWith('--base='));
const BASE = (baseArg ? baseArg.split('=')[1] : 'http://127.0.0.1:3100') + '/api';
const cmdArg = process.argv.find((a) => a.startsWith('--command='));
const command = cmdArg ? cmdArg.slice('--command='.length) : null; // for the `process` adapter: an EXECUTABLE name, not a shell line
const argsArg = process.argv.find((a) => a.startsWith('--args='));
const cmdArgs = argsArg ? argsArg.slice('--args='.length).split('|') : []; // pipe-separated argv for `process`
const [adapterType, model] = args;
if (!adapterType) {
  console.error('usage: node scripts/spike-adapter.mjs <adapterType> [model]');
  process.exit(2);
}

const SANDBOX_ROOT = path.resolve('C:/Users/QuyetNV/WorkSpace/Personal/projects/sandbox');
const cwd = path.join(SANDBOX_ROOT, adapterType);
// path guard: never let a spike agent run outside the sandbox
if (!path.resolve(cwd).startsWith(SANDBOX_ROOT + path.sep)) throw new Error('cwd outside sandbox');
mkdirSync(cwd, { recursive: true });
const target = path.join(cwd, 'hello.txt');
if (existsSync(target)) rmSync(target);

async function api(method, route, body) {
  const res = await fetch(BASE + route, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 400)}`);
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COMPANY_NAME = 'SPIKE-sandbox';
const companies = await api('GET', '/companies');
let company = (Array.isArray(companies) ? companies : companies.companies ?? []).find((c) => c.name === COMPANY_NAME);
if (!company) company = await api('POST', '/companies', { name: COMPANY_NAME, description: 'P0 adapter smoke tests. Safe to archive.' });
console.log('company', company.id);

const adapterConfig = { cwd, timeoutSec: 240, maxTurnsPerRun: 12 };
if (model) adapterConfig.model = model;
if (command) { adapterConfig.command = command; adapterConfig.args = cmdArgs; }
const agent = await api('POST', `/companies/${company.id}/agents`, {
  name: `Spike-${adapterType}-${Date.now().toString(36)}`,
  role: 'engineer',
  title: 'Spike Engineer',
  capabilities: 'writes small files',
  adapterType,
  adapterConfig,
});
console.log('agent', agent.id ?? agent.agent?.id, 'adapter', adapterType, 'model', model ?? '(default)');
const agentId = agent.id ?? agent.agent?.id;

const issue = await api('POST', `/companies/${company.id}/issues`, {
  title: 'Write hello.txt (' + adapterType + ' ' + Date.now().toString(36) + ')', // unique: issue creation is idempotent
  description: 'Create a file named hello.txt in the current working directory containing exactly: hello from ' + adapterType + '\nThen mark this issue done and reply with one short sentence.',
  status: 'todo',
  priority: 'low',
  assigneeAgentId: agentId,
});
const issueId = issue.id ?? issue.issue?.id;
console.log('issue', issueId);

const started = Date.now();
let last = '';
const LIMIT_MS = 6 * 60 * 1000;
while (Date.now() - started < LIMIT_MS) {
  await sleep(5000);
  const cur = await api('GET', `/issues/${issueId}`);
  const st = cur.status ?? cur.issue?.status;
  if (st !== last) { console.log(`[${Math.round((Date.now() - started) / 1000)}s] issue status: ${st}`); last = st; }
  if (existsSync(target) && (command || ['done', 'in_review'].includes(st))) break;
  if (['done', 'cancelled', 'blocked'].includes(st)) break;
}

const result = {
  adapterType,
  model: model ?? null,
  fileCreated: existsSync(target),
  fileContent: existsSync(target) ? readFileSync(target, 'utf8').trim() : null,
  finalIssueStatus: last,
  seconds: Math.round((Date.now() - started) / 1000),
  companyId: company.id,
  agentId,
  issueId,
};
console.log('RESULT ' + JSON.stringify(result));
process.exit(result.fileCreated ? 0 : 1);
