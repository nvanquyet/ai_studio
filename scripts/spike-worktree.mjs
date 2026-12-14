#!/usr/bin/env node
// P0.6: do isolated git worktrees work on native Windows? Enables the experimental flag on OUR local Paperclip instance,
// creates a throw-away git repo + project with a git_worktree policy, runs one claude_local issue, then inspects git.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:3100/api';
const MODEL = process.argv[2] || 'claude-haiku-5-5';
const REPO = path.resolve('C:/Users/QuyetNV/WorkSpace/Personal/projects/sandbox-git');
const PROJECTS_ROOT = path.resolve('C:/Users/QuyetNV/WorkSpace/Personal/projects');
if (!REPO.startsWith(PROJECTS_ROOT + path.sep)) throw new Error('repo outside projects root');

const api = async (m, r, b) => { const res = await fetch(BASE + r, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const t = await res.text(); if (!res.ok) throw new Error(`${m} ${r} -> ${res.status} ${t.slice(0, 600)}`); return t ? JSON.parse(t) : null; };
const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) throw-away repo with one commit on main
if (!existsSync(path.join(REPO, '.git'))) {
  mkdirSync(REPO, { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(REPO, 'README.md'), '# sandbox-git\n');
  git('add', '.');
  git('-c', 'user.name=spike', '-c', 'user.email=spike@example.invalid', 'commit', '-q', '-m', 'init');
}
console.log('repo head', git('rev-parse', '--short', 'HEAD'), 'branch', git('branch', '--show-current'));

// 2) turn the experiment on (local instance only)
const flags = await api('PATCH', '/instance/settings/experimental', { enableIsolatedWorkspaces: true });
console.log('enableIsolatedWorkspaces =', flags.enableIsolatedWorkspaces);

const cs = await api('GET', '/companies');
const company = (Array.isArray(cs) ? cs : cs.companies).find((c) => c.name === 'SPIKE-sandbox');

// 3) project with a git_worktree policy
const project = await api('POST', `/companies/${company.id}/projects`, {
  name: 'sandbox-git-' + Date.now().toString(36),
  workspace: { sourceType: 'git_repo', cwd: REPO, defaultRef: 'main', isPrimary: true },
  executionWorkspacePolicy: {
    enabled: true, defaultMode: 'isolated_workspace', allowIssueOverride: true,
    workspaceStrategy: { type: 'git_worktree', baseRef: 'main', branchTemplate: '{{issue.identifier}}-{{slug}}' },
  },
});
console.log('project', project.id);

const agent = await api('POST', `/companies/${company.id}/agents`, {
  name: 'WorktreeWorker-' + Date.now().toString(36), role: 'engineer', title: 'Worker', capabilities: 'writes files',
  adapterType: 'claude_local', adapterConfig: { cwd: REPO, model: MODEL, timeoutSec: 240, maxTurnsPerRun: 12 },
});
const issue = await api('POST', `/companies/${company.id}/issues`, {
  title: 'Add feature.txt ' + Date.now().toString(36),
  description: 'Create a file feature.txt containing the word feature in the current working directory. Do not run git commands. Then mark the issue done with a one-line comment.',
  status: 'todo', priority: 'low', projectId: project.id, assigneeAgentId: agent.id,
});
console.log('issue', issue.id, issue.identifier ?? '');

const t0 = Date.now(); let last = '';
while (Date.now() - t0 < 7 * 60 * 1000) {
  await sleep(6000);
  const cur = await api('GET', `/issues/${issue.id}`);
  if (cur.status !== last) { console.log(`[${Math.round((Date.now() - t0) / 1000)}s] status`, cur.status, 'execWorkspaceId', cur.executionWorkspaceId ?? null); last = cur.status; }
  if (['done', 'in_review', 'blocked', 'cancelled'].includes(cur.status)) break;
}

// 4) inspect git: was a worktree/branch created, and is main untouched?
const worktrees = git('worktree', 'list', '--porcelain').split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/).filter(Boolean));
const branches = git('branch', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean);
const mainHasFile = existsSync(path.join(REPO, 'feature.txt'));
const extra = worktrees.slice(1).map((w) => ({ path: w[0]?.replace('worktree ', ''), branch: w.find((l) => l.startsWith('branch '))?.replace('branch refs/heads/', '') }));
const inWorktree = extra.map((w) => ({ ...w, hasFeature: w.path ? existsSync(path.join(w.path, 'feature.txt')) : false }));
const result = { worktreeCount: extra.length, worktrees: inWorktree, branches, featureFileInMainCheckout: mainHasFile, mainStillClean: git('status', '--porcelain') === '', finalStatus: last };
console.log('RESULT ' + JSON.stringify(result, null, 1));
process.exit(extra.length > 0 && !mainHasFile ? 0 : 1);
