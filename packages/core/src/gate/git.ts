import { execFileSync } from 'node:child_process';

/** Thin wrapper so tests (or a dry run) can swap the process runner. */
export type GitRunner = (cwd: string, args: readonly string[]) => string;

// GIT_OPTIONAL_LOCKS=0: `git status` must not refresh .git/index, so looking at an attached (maybe production) repo never writes into it.
export const realGit: GitRunner = (cwd, args) =>
  execFileSync('git', [...args], { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).replace(/\r?\n$/, '');

/** Files the agent runtimes drop into a worktree. Never part of a task's change: excluded from the diff and from the commit. */
export const RUNTIME_ARTIFACTS = ['**/.claude/settings.local.json', '.paperclip/**', '.codex/**', '.paperclip-*'] as const;
const EXCLUDES = RUNTIME_ARTIFACTS.map((g) => `:(exclude,glob)${g}`);

const lines = (s: string): string[] => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * Every path a task changed relative to `baseRef`: committed, modified and untracked-but-not-ignored.
 * Agents work uncommitted inside the worktree, so the plain `base..branch` diff would be empty.
 */
export function changedPaths(worktree: string, baseRef: string, git: GitRunner = realGit): string[] {
  const tracked = lines(git(worktree, ['diff', '--name-only', baseRef, '--', '.', ...EXCLUDES]));
  const untracked = lines(git(worktree, ['ls-files', '--others', '--exclude-standard', '--', '.', ...EXCLUDES]));
  return [...new Set([...tracked, ...untracked])].sort();
}

/** Untracked, non-ignored files of a worktree (runtime artifacts excluded). */
export function untrackedPaths(worktree: string, git: GitRunner = realGit): string[] {
  return lines(git(worktree, ['ls-files', '--others', '--exclude-standard', '--', '.', ...EXCLUDES]));
}

/** Unified diff of tracked changes against `baseRef` (runtime artifacts excluded). Untracked files are not in it; read them with untrackedPaths. */
export function diffText(worktree: string, baseRef: string, git: GitRunner = realGit): string {
  return git(worktree, ['diff', '--no-color', '-U0', baseRef, '--', '.', ...EXCLUDES]);
}

export function currentBranch(repo: string, git: GitRunner = realGit): string {
  return git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export function isClean(repo: string, git: GitRunner = realGit): boolean {
  return git(repo, ['status', '--porcelain']) === '';
}

const IDENT = ['-c', 'user.name=ai-studio', '-c', 'user.email=ai-studio@localhost.invalid'];

/** Stage and commit everything in the worktree. Returns the new commit sha (or the current one if there was nothing to commit). */
export function commitAll(worktree: string, message: string, git: GitRunner = realGit): string {
  git(worktree, ['add', '-A', '--', '.', ...EXCLUDES]);
  if (git(worktree, ['diff', '--cached', '--name-only']) !== '') git(worktree, [...IDENT, 'commit', '-q', '-m', message]);
  return git(worktree, ['rev-parse', 'HEAD']);
}

export interface MergeResult { sha: string; base: string; branch: string }

/**
 * Merge `branch` into the base branch checked out in `repo` with a merge commit. Refuses unless the repo is on `base` and clean,
 * so an unrelated local edit can never be swept into a task merge. On conflict the merge is aborted and an error thrown.
 */
export function mergeBranch(repo: string, base: string, branch: string, message: string, git: GitRunner = realGit): MergeResult {
  const on = currentBranch(repo, git);
  if (on !== base) throw new Error(`refusing to merge: repo is on "${on}", expected "${base}"`);
  if (!isClean(repo, git)) throw new Error('refusing to merge: the main checkout has uncommitted changes');
  try {
    git(repo, [...IDENT, 'merge', '--no-ff', '-q', '-m', message, branch]);
  } catch (e) {
    try { git(repo, ['merge', '--abort']); } catch { /* nothing to abort */ }
    throw new Error(`merge of ${branch} into ${base} failed (conflict?): ${(e as Error).message.split('\n')[0]}`);
  }
  return { sha: git(repo, ['rev-parse', 'HEAD']), base, branch };
}
