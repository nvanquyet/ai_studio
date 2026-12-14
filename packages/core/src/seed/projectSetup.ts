import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig, StudioConfig } from '../config.js';
import { assertWorkingDir } from '../pathGuard.js';
import { buildProjectPayload } from '../intake/policy.js';
import { realGit } from '../gate/git.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';

/** Fixed locations of a studio install: projects live under Personal/projects, worktrees outside each repo. */
export interface StudioPaths { personal: string; projectsRoot: string; worktrees: (projectId: string) => string }
export const studioPaths = (personal: string, projectsRoot: string = path.join(personal, 'projects')): StudioPaths => ({ personal, projectsRoot, worktrees: (id) => path.join(projectsRoot, '_worktrees', id) });

/**
 * Make a studio project real: the git repo (initialised with one commit when missing), the worktree parent outside the repo, and the Paperclip
 * project that gives every issue its own worktree. Idempotent. Returns what it did, one line each.
 */
export async function setupProject(api: PaperclipApi, studio: StudioConfig, project: ProjectConfig, paths: StudioPaths): Promise<string[]> {
  const done: string[] = [];
  assertWorkingDir(project.repo, { allowedRoots: [paths.projectsRoot], deniedPaths: studio.readOnlyReferences });
  mkdirSync(project.repo, { recursive: true });
  if (!existsSync(path.join(project.repo, '.git'))) {
    realGit(project.repo, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(project.repo, 'README.md'), `# ${project.name}\n\nManaged by AI Studio.\n`);
    writeFileSync(path.join(project.repo, '.gitignore'), 'node_modules/\n.env\n*.key\n');
    realGit(project.repo, ['add', '-A']);
    realGit(project.repo, ['-c', 'user.name=ai-studio', '-c', 'user.email=ai-studio@localhost.invalid', 'commit', '-q', '-m', 'chore: initial commit']);
    done.push('git repo initialised at ' + project.repo);
  }
  const parent = paths.worktrees(project.id);
  mkdirSync(parent, { recursive: true });
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === studio.company.name);
  if (!company) throw new Error(`company "${studio.company.name}" not found; seed first`);
  const payload = buildProjectPayload(project, parent);
  const existing = asList<{ id: string; name: string }>(await api.request('GET', `/companies/${company.id}/projects`), 'projects').find((p) => p.name === payload.name);
  if (existing) { const { workspace: _w, ...patch } = payload; await api.request('PATCH', `/projects/${existing.id}`, patch); done.push(`Paperclip project updated (${existing.id})`); }
  else { const c = await api.request<{ id: string }>('POST', `/companies/${company.id}/projects`, payload); done.push(`Paperclip project created (${c.id})`); }
  return done;
}
