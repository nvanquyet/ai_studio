import path from 'node:path';

/**
 * Machine-specific locations, derived from where this install sits. Config files never hold them as literal paths: they write
 * ${STUDIO_ROOT}, ${PERSONAL}, ${DATA} or ${PROJECTS} and the loader fills them in, so the same config works on any machine and folder.
 */
export interface PathVars { STUDIO_ROOT: string; PERSONAL: string; DATA: string; PROJECTS: string }

/** `configDir` is <install>/config. Env: STUDIO_DATA_DIR and STUDIO_PROJECTS_ROOT move data and project repos elsewhere. */
export function pathVarsFor(configDir: string, env: NodeJS.ProcessEnv = process.env): PathVars {
  const root = path.resolve(configDir, '..');
  const personal = path.resolve(root, '..');
  return {
    STUDIO_ROOT: root, PERSONAL: personal,
    DATA: env.STUDIO_DATA_DIR ? path.resolve(env.STUDIO_DATA_DIR) : path.join(root, 'data'),
    PROJECTS: env.STUDIO_PROJECTS_ROOT ? path.resolve(env.STUDIO_PROJECTS_ROOT) : path.join(personal, 'projects'),
  };
}

const TOKEN = /\$\{(STUDIO_ROOT|PERSONAL|DATA|PROJECTS)\}/g;
const HAS_TOKEN = /\$\{(?:STUDIO_ROOT|PERSONAL|DATA|PROJECTS)\}/;

/** Replace ${VAR} in every string of a parsed YAML value. A string that held a variable is a path: it is normalised (so "..\x" works). */
export function expandVars<T>(value: T, vars?: PathVars): T {
  if (!vars) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return HAS_TOKEN.test(v) ? path.normalize(v.replace(TOKEN, (_m, k: keyof PathVars) => vars[k])) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** The inverse, for files the console writes: an absolute path under a known root is stored with its variable. */
export function collapseVars(p: string, vars: PathVars): string {
  const norm = (x: string) => path.normalize(x).toLowerCase();
  for (const k of ['DATA', 'PROJECTS', 'STUDIO_ROOT'] as const) {
    const base = vars[k]; const a = norm(p), b = norm(base);
    if (a === b || a.startsWith(b + path.sep)) return '${' + k + '}' + p.slice(base.length);
  }
  return p;
}
