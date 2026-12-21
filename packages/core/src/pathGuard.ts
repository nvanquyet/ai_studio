import { layoutPaths } from './layout.js';
import path from 'node:path';
import type { ProjectConfig, StudioConfig } from './config.js';
import type { PathVars } from './paths.js';

export interface PathGuardOptions {
  /** Roots agents may work under (absolute). */
  allowedRoots: readonly string[];
  /** Absolute paths that are never allowed, even if they sit under an allowed root. */
  deniedPaths?: readonly string[];
  /**
   * Absolute paths that a working directory may be neither inside NOR above (the studio install, its data, vendor sources).
   * "Above" matters because a workspace root usually contains the studio itself: a repo set to that parent folder would hand agents the studio.
   */
  protectedPaths?: readonly string[];
}

const IS_WIN = process.platform === 'win32';
const canon = (p: string): string => {
  const r = path.resolve(p);
  return IS_WIN ? r.toLowerCase() : r;
};

/** True when `child` is `parent` itself or sits below it (after resolving `..` and relative segments). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(canon(parent), canon(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export type PathVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Check an agent working directory. A path is allowed only if it is strictly below an allowed root
 * (the root itself is refused so a department can never be pointed at a whole workspace folder),
 * not inside any denied path (for example the read-only reference project), and neither inside nor above a protected path.
 */
export function checkWorkingDir(cwd: string, opts: PathGuardOptions): PathVerdict {
  if (!cwd || !path.isAbsolute(cwd)) return { ok: false, reason: `cwd must be an absolute path: "${cwd}"` };
  for (const d of opts.deniedPaths ?? []) {
    if (isInside(d, cwd)) return { ok: false, reason: `cwd is inside a denied path: ${d}` };
  }
  for (const p of opts.protectedPaths ?? []) {
    if (isInside(p, cwd)) return { ok: false, reason: `cwd is inside the studio's own files: ${p}` };
    if (isInside(cwd, p)) return { ok: false, reason: `cwd contains the studio's own files (${p}); point the project at its repo folder, not a parent of the studio` };
  }
  const root = opts.allowedRoots.find((r) => isInside(r, cwd) && canon(r) !== canon(cwd));
  if (!root) return { ok: false, reason: `cwd is not below an allowed root: ${opts.allowedRoots.join(', ')}` };
  return { ok: true };
}

/** Throwing variant for scripts. */
export function assertWorkingDir(cwd: string, opts: PathGuardOptions): void {
  const v = checkWorkingDir(cwd, opts);
  if (!v.ok) throw new Error(`path guard: ${v.reason}`);
}

/**
 * The guard for agent working directories on this machine: below ${PROJECTS} or a declared workspace root, never in a read-only reference,
 * never in or above the studio install, its data folder or the vendor sources.
 */
export function projectGuard(studio: StudioConfig, vars: PathVars): PathGuardOptions {
  return {
    allowedRoots: [vars.PROJECTS, ...Object.values(vars.roots)],
    deniedPaths: studio.readOnlyReferences,
    protectedPaths: [vars.STUDIO_ROOT, vars.DATA, path.join(vars.PERSONAL, 'vendor')],
  };
}

/** Parent folder of a project's per-task worktrees. One definition for setup, the console and the gate. */
export function worktreeDirOf(project: ProjectConfig, vars: PathVars): string {
  if (project.worktreeDir) return project.worktreeDir;
  if (project.layout) return layoutPaths(project.layout).worktrees;
  return path.join(vars.PROJECTS, '_worktrees', project.id);
}

/**
 * Every problem with where a project points, as readable lines (empty = fine). Pure: no disk access.
 * write projects: the repo must pass the agent guard, and the worktree folder must be outside the repo and pass it too.
 * read-only projects: the repo must be below a declared root or inside a read-only reference; no worktrees are made.
 */
export function checkProject(project: ProjectConfig, studio: StudioConfig, vars: PathVars): string[] {
  const g = projectGuard(studio, vars);
  if (!path.isAbsolute(project.repo)) return [`repo must be an absolute path: "${project.repo}"`];
  if (project.access === 'read-only') {
    const underRoot = g.allowedRoots.some((r) => isInside(r, project.repo) && canon(r) !== canon(project.repo));
    const isReference = studio.readOnlyReferences.some((r) => isInside(r, project.repo));
    const out: string[] = [];
    for (const p of g.protectedPaths ?? []) if (isInside(p, project.repo) || isInside(project.repo, p)) out.push(`repo overlaps the studio's own files: ${p}`);
    if (!underRoot && !isReference) out.push(`repo is not below a declared root (${g.allowedRoots.join(', ')}) nor a read-only reference`);
    return out;
  }
  const out: string[] = [];
  if (project.layout) {
    const l = layoutPaths(project.layout);
    if (canon(l.project) !== canon(project.repo)) out.push(`layout: repo must be ROOT/${project.layout.project} (${l.project}), not ${project.repo}`);
    for (const p of g.protectedPaths ?? []) if (isInside(p, l.root)) out.push(`layout: ROOT is inside the studio's own files: ${p}`);
    if (!g.allowedRoots.some((r) => isInside(r, l.root))) out.push(`layout: ROOT ${l.root} is not a declared workspace root (data/roots.yaml)`);
  }
  const repo = checkWorkingDir(project.repo, g);
  if (!repo.ok) out.push(`repo: ${repo.reason}${studio.readOnlyReferences.some((r) => isInside(r, project.repo)) ? ' (set access: read-only to only watch it, or remove it from readOnlyReferences to let agents work on it)' : ''}`);
  const wt = worktreeDirOf(project, vars);
  if (isInside(project.repo, wt)) out.push(`worktreeDir must be outside the repo: ${wt}`);
  else if (isInside(wt, project.repo)) out.push(`worktreeDir must not contain the repo: ${wt}`);
  else { const w = checkWorkingDir(wt, g); if (!w.ok) out.push(`worktreeDir: ${w.reason}`); }
  return out;
}
