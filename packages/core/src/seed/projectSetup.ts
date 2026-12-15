import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig, StudioConfig } from '../config.js';
import { checkProject, worktreeDirOf } from '../pathGuard.js';
import type { PathVars } from '../paths.js';
import { buildProjectPayload } from '../intake/policy.js';
import { realGit } from '../gate/git.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';

/**
 * Make a studio project real: the git repo (managed projects only: initialised with one commit when missing), the worktree parent outside the
 * repo, and the Paperclip project that gives every issue its own worktree. An attached repo is never initialised or written to.
 * Idempotent. Returns what it did, one line each.
 */
export async function setupProject(api: PaperclipApi, studio: StudioConfig, project: ProjectConfig, vars: PathVars): Promise<string[]> {
  const done: string[] = [];
  if (project.access === 'read-only') throw new Error(`project "${project.id}" is read-only: nothing to set up (it is only watched from the console)`);
  const problems = checkProject(project, studio, vars);
  if (problems.length) throw new Error(`path guard: ${problems.join('; ')}`);
  if (!existsSync(path.join(project.repo, '.git'))) {
    if (project.mode === 'attached') throw new Error(`${project.repo} is not a git repository. The studio does not initialise attached folders: run "git init" and make a first commit there yourself, then retry.`);
    mkdirSync(project.repo, { recursive: true });
    realGit(project.repo, ['init', '-q', '-b', project.baseBranch]);
    writeFileSync(path.join(project.repo, 'README.md'), `# ${project.name}\n\nManaged by AI Studio.\n`);
    writeFileSync(path.join(project.repo, '.gitignore'), 'node_modules/\n.env\n*.key\n');
    realGit(project.repo, ['add', '-A']);
    realGit(project.repo, ['-c', 'user.name=ai-studio', '-c', 'user.email=ai-studio@localhost.invalid', 'commit', '-q', '-m', 'chore: initial commit']);
    done.push('git repo initialised at ' + project.repo);
  }
  const parent = worktreeDirOf(project, vars);
  mkdirSync(parent, { recursive: true });
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === studio.company.name);
  if (!company) throw new Error(`company "${studio.company.name}" not found; seed first`);
  const payload = buildProjectPayload(project, parent, project.baseBranch);
  const existing = asList<{ id: string; name: string }>(await api.request('GET', `/companies/${company.id}/projects`), 'projects').find((p) => p.name === payload.name);
  if (existing) { const { workspace: _w, ...patch } = payload; await api.request('PATCH', `/projects/${existing.id}`, patch); done.push(`Paperclip project updated (${existing.id})`); }
  else { const c = await api.request<{ id: string }>('POST', `/companies/${company.id}/projects`, payload); done.push(`Paperclip project created (${c.id})`); }
  return done;
}
