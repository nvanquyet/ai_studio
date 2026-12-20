// Import an existing Paperclip board into a paused, isolated project. Git and Paperclip are read only here.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../loader.js';
import { pathVarsFor } from '../paths.js';
import { asList, PaperclipClient } from '../paperclip/client.js';
import { prepareInstance } from '../agency/instance.js';
import { addLog, atomic, control, instance, read, readBrief, stateOf, type Runtime } from '../agency/state.js';
import { locate, type Issue } from '../agency/workspace.js';
import { realGit } from '../gate/git.js';
import type { RawAgent } from '../console/model.js';

const configDir = path.resolve(import.meta.dirname, '../../../../config');
const vars = pathVarsFor(configDir);
const cfg = loadConfig(configDir, readdirSync);
const p = cfg.projects.find((x) => x.id === process.argv[2]);
if (!p) throw Error('Usage: prepare-flow.ts <project> [paused-agent-list.json]');
const ctrl = control(instance(vars,p),p.id);
if (ctrl.running) throw Error('Pause this project before importing it');
const base = (process.env.PAPERCLIP_API_URL ?? 'http://127.0.0.1:3100').replace(/(\/api)?\/?$/,'') + '/api';
const api = new PaperclipClient(base);
const company = asList<{id:string; name:string}>(await api.request('GET','/companies'),'companies').find((c) => c.name === cfg.studio.company.name);
if (!company) throw Error('Missing company');
const companyUrl = '/companies/' + company.id;
const projects = asList<{id:string; name:string}>(await api.request('GET',companyUrl + '/projects'),'projects').filter((x) => x.name === p.name);
if (projects.length !== 1) throw Error('Cannot identify project');
const agents = asList<RawAgent>(await api.request('GET',companyUrl+'/agents'),'agents').filter((a) => a.metadata?.studio?.project === p.id);
if (agents.some((a) => a.status === 'running')) throw Error('Agents are still active');
if (process.argv[3]) {
  const ids = read<{id:string}[]>(path.resolve(process.argv[3]),[]).map((x) => x.id);
  ctrl.pausedAgents = agents.filter((a) => a.status === 'paused' && ids.includes(a.id)).map((a) => a.id);
}
const dir = prepareInstance(vars, cfg, p, base);
const s = stateOf(dir);
const r = read<Runtime>(path.join(dir,'runtime.json'), null!);
const rows = asList<Issue>(await api.request('GET',companyUrl+'/issues?projectId='+projects[0]!.id+'&limit=500'),'issues');
for (const row of rows.filter((x) => x.projectId === projects[0]!.id && x.status !== 'cancelled')) {
  const full = await api.request<Issue>('GET','/issues/' + row.id);
  const notes = asList<{body:string}>(await api.request('GET','/issues/' + row.id + '/comments'),'comments').map((c) => c.body).join('\n');
  const worker = agents.find((a) => a.id === (full.executionState?.returnAssignee?.agentId ?? full.assigneeAgentId));
  const e = s.tasks[row.id] ??= { identifier: row.identifier, worker: worker?.id, department: worker?.metadata?.studio?.department, account: worker?.metadata?.studio?.account?.id };
  try {
    Object.assign(e, locate(r, full, notes, e));
    if (e.head && e.cwd) e.base = realGit(p.repo,['merge-base', p.baseBranch, e.head]);
    delete e.error;
  } catch (error) { e.error = String(error); }
  console.log(row.identifier, row.status, e.branch ?? 'shared', e.merged?.slice(0,9) ?? e.head?.slice(0,9) ?? 'unresolved');
}
if (!existsSync(path.join(dir,'input.json'))) atomic(path.join(dir,'input.json'),readBrief(dir,p));
addLog(s,'Imported ' + Object.keys(s.tasks).length + ' Paperclip issues. Project paused.');
atomic(path.join(dir,'state.json'),s);
atomic(path.join(dir,'control.json'),ctrl);
console.log('Prepared ' + dir);
