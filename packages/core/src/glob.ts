/**
 * Minimal glob -> RegExp. Supports `**` (any depth, including none), `*` (within one segment),
 * `?` (one char). Paths are normalised to forward slashes first. Matching is case-insensitive
 * because the primary host is Windows.
 */
const cache = new Map<string, RegExp>();

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
}

export function globToRegExp(glob: string): RegExp {
  const cached = cache.get(glob);
  if (cached) return cached;
  const g = normalizePath(glob);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        // `**/` matches zero or more directories; a trailing `**` matches everything below
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  const out = new RegExp('^' + re + '$', 'i');
  cache.set(glob, out);
  return out;
}

export function matchesGlob(filePath: string, glob: string): boolean {
  return globToRegExp(glob).test(normalizePath(filePath));
}

export function matchesAny(filePath: string, globs: readonly string[]): boolean {
  return globs.some((g) => matchesGlob(filePath, g));
}
