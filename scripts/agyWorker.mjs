// Paperclip process adapter for Antigravity workers. The review adapter is separate.
import { spawn } from 'node:child_process';
import { commitAll, isClean } from '../packages/core/src/gate/git.js';
import { execFileSync } from 'node:child_process';
import { agyInput, parseAgyStream, pickAssigned } from './agyReview.mjs';
const env = process.env;
const api = async (method, url, body) => {
  const res = await fetch(env.PAPERCLIP_API_URL + '/api' + url, { method,
    headers: { 'content-type': 'application/json', 'x-paperclip-run-id': env.PAPERCLIP_RUN_ID,
      ...(env.PAPERCLIP_API_KEY ? { authorization: 'Bearer ' + env.PAPERCLIP_API_KEY } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw Error(method + ' ' + url + ' ' + res.status + ' ' + (await res.text()).slice(0, 600));
  return res.json();
};
const list = await api('GET', '/companies/' + env.PAPERCLIP_COMPANY_ID + '/issues?assigneeAgentId=' + env.PAPERCLIP_AGENT_ID);
const row = pickAssigned(list, env.PAPERCLIP_AGENT_ID);
if (row) {
  const task = await api('GET', '/issues/' + row.id);
  const cwd = task.assigneeAdapterOverrides?.adapterConfig?.cwd ?? task.currentExecutionWorkspace?.cwd ?? process.cwd();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  if (!git('branch', '--show-current').startsWith('studio/')) throw Error('Expected an isolated Studio task worktree');
  const comments = await api('GET', '/issues/' + row.id + '/comments');
  const args = ['--model', env.AGY_MODEL, '--mode', 'accept-edits', '--dangerously-skip-permissions', '--print', '', '--input-format', 'stream-json', '--output-format', 'stream-json'];
  if (env.AGY_EFFORT) args.push('--effort', env.AGY_EFFORT);
  const childEnv = { ...env };
  delete childEnv.PAPERCLIP_API_KEY;
  const child = spawn('agy', args, { cwd, env: childEnv, windowsHide: true });
  let output = '';
  child.stdout.on('data', (s) => { output += s; });
  child.stderr.pipe(process.stderr);
  child.stdin.end(agyInput([task.title, task.description, ...comments.slice(-4).map((c) => c.body),
    'Edit files here. The wrapper handles Paperclip status and commits. Finish with evidence.'].join('\n')));
  const code = await new Promise((resolve, reject) => child.on('error', reject).on('close', resolve));
  const answer = parseAgyStream(output);
  if (code || answer.error || !answer.text) throw Error(answer.error || 'No result from Antigravity');
  if (answer.usage) console.log('Studio usage ' + JSON.stringify(answer.usage));
  if (!isClean(cwd)) commitAll(cwd, 'work: ' + task.identifier + ' ' + task.title);
  await api('PATCH', '/issues/' + row.id, { status: 'in_review', assigneeAgentId: null, assigneeUserId: 'local-board', comment: answer.text + '\nCommit: ' + git('rev-parse','HEAD') });
}
