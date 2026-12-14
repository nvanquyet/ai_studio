import path from 'node:path';

export interface PathGuardOptions {
  /** Roots agents may work under (absolute). */
  allowedRoots: readonly string[];
  /** Absolute paths that are never allowed, even if they sit under an allowed root. */
  deniedPaths?: readonly string[];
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
 * (the root itself is refused so a department can never be pointed at the whole projects folder)
 * and not inside any denied path (for example the read-only reference project).
 */
export function checkWorkingDir(cwd: string, opts: PathGuardOptions): PathVerdict {
  if (!cwd || !path.isAbsolute(cwd)) return { ok: false, reason: `cwd must be an absolute path: "${cwd}"` };
  for (const d of opts.deniedPaths ?? []) {
    if (isInside(d, cwd)) return { ok: false, reason: `cwd is inside a denied path: ${d}` };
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
