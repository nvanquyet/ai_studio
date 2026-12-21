import { LAYOUT_MARKER, STUDIO_DIR } from './layout.js';
import { readdirSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';

/**
 * Machine-specific locations, derived from where this install sits. Config files never hold them as literal paths: they write
 * ${STUDIO_ROOT}, ${PERSONAL}, ${DATA}, ${PROJECTS} or ${ROOT:<name>} and the loader fills them in, so the same config works on any machine.
 *
 * `roots` are the workspace roots of THIS machine (for example `workspace: D:\Games\WorkSpace`), kept in ${DATA}\roots.yaml, which is
 * not in git. A project repo can live under any of them (or under ${PROJECTS}): the studio manages projects, it does not have to hold them.
 */
export interface PathVars { STUDIO_ROOT: string; PERSONAL: string; DATA: string; PROJECTS: string; roots: Record<string, string> }

export const ROOTS_FILE = 'roots.yaml';
export const ROOT_NAME = /^[a-z][a-z0-9-]{1,31}$/;

/** Read ${DATA}\roots.yaml (`roots: { name: absolute path }`). Missing file = no roots. Throws on a bad name or a relative path. */
export function readRoots(dataDir: string): Record<string, string> {
  const file = path.join(dataDir, ROOTS_FILE);
  if (!existsSync(file)) return {};
  const doc = (parse(readFileSync(file, 'utf8')) ?? {}) as { roots?: Record<string, unknown> };
  const out: Record<string, string> = {};
  for (const [name, dir] of Object.entries(doc.roots ?? {})) {
    if (!ROOT_NAME.test(name)) throw new Error(`${file}: root name "${name}" must be kebab-case, 2-32 chars`);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error(`${file}: root "${name}" must be an absolute path`);
    out[name] = path.normalize(dir);
  }
  return out;
}

/** Add or replace one root in ${DATA}\roots.yaml. Returns the new set. */
export function saveRoot(dataDir: string, name: string, dir: string): Record<string, string> {
  if (!ROOT_NAME.test(name)) throw new Error(`root name "${name}" must be kebab-case, 2-32 chars`);
  if (!path.isAbsolute(dir)) throw new Error(`root "${name}" must be an absolute path`);
  const roots = { ...readRoots(dataDir), [name]: path.normalize(dir) };
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, ROOTS_FILE), '# Workspace roots of THIS machine (not in git). Project repos may live under any of them; config writes ${ROOT:<name>}.\n' + stringify({ roots }));
  return roots;
}

/**
 * `configDir` is <install>/config. Env: STUDIO_DATA_DIR and STUDIO_PROJECTS_ROOT move data and new project repos elsewhere.
 * `roots` defaults to the content of ${DATA}\roots.yaml.
 */
export function pathVarsFor(configDir: string, env: NodeJS.ProcessEnv = process.env, roots?: Record<string, string>): PathVars {
  const root = path.resolve(configDir, '..');
  const personal = path.resolve(root, '..');
  const data = env.STUDIO_DATA_DIR ? path.resolve(env.STUDIO_DATA_DIR) : path.join(root, 'data');
  return {
    STUDIO_ROOT: root, PERSONAL: personal, DATA: data,
    PROJECTS: env.STUDIO_PROJECTS_ROOT ? path.resolve(env.STUDIO_PROJECTS_ROOT) : path.join(personal, 'projects'),
    roots: roots ?? readRoots(data),
  };
}

const TOKEN = /\$\{(STUDIO_ROOT|PERSONAL|DATA|PROJECTS|ROOT:[a-z][a-z0-9-]*)\}/g;
const HAS_TOKEN = /\$\{(?:STUDIO_ROOT|PERSONAL|DATA|PROJECTS|ROOT:[a-z][a-z0-9-]*)\}/;

function valueOf(key: string, vars: PathVars): string {
  if (!key.startsWith('ROOT:')) return vars[key as 'STUDIO_ROOT' | 'PERSONAL' | 'DATA' | 'PROJECTS'];
  const name = key.slice(5);
  const dir = vars.roots[name];
  if (!dir) throw new Error(`unknown workspace root "\${ROOT:${name}}": add "${name}" to ${path.join(vars.DATA, ROOTS_FILE)} (known: ${Object.keys(vars.roots).join(', ') || 'none'})`);
  return dir;
}

/** Replace ${VAR} in every string of a parsed YAML value. A string that held a variable is a path: it is normalised (so "..\x" works). */
export function expandVars<T>(value: T, vars?: PathVars): T {
  if (!vars) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return HAS_TOKEN.test(v) ? path.normalize(v.replace(TOKEN, (_m, k: string) => valueOf(k, vars))) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** The inverse, for files the console writes: an absolute path under a known root is stored with its variable (the deepest root wins). */
export function collapseVars(p: string, vars: PathVars): string {
  const norm = (x: string) => path.normalize(x).toLowerCase();
  const candidates: [string, string][] = [
    ['DATA', vars.DATA], ['PROJECTS', vars.PROJECTS], ['STUDIO_ROOT', vars.STUDIO_ROOT],
    ...Object.entries(vars.roots).map(([n, d]): [string, string] => [`ROOT:${n}`, d]),
  ];
  let best: [string, string] | null = null;
  for (const [k, base] of candidates) {
    const a = norm(p), b = norm(base);
    if ((a === b || a.startsWith(b + path.sep)) && (!best || base.length > best[1].length)) best = [k, base];
  }
  return best ? '${' + best[0] + '}' + path.normalize(p).slice(path.normalize(best[1]).length) : p;
}

/** Project-local YAML shadows a shipped example. Never write project edits into the template. */
export function localProjectFile(vars: PathVars, id: string): string {
  if (!ROOT_NAME.test(id)) throw Error('Invalid project id');
  // A studio-layout game keeps its config inside its own ROOT/.studio (registered as workspace root <id>), never in ${PROJECTS}.
  const root = layoutRootOf(vars, id);
  if (root) return path.join(root, STUDIO_DIR, '_flows', id, 'config', 'projects', id + '.yaml');
  return path.join(vars.PROJECTS,'_flows',id,'config','projects',id + '.yaml');
}
/** ROOT of a studio-layout game: workspace root named <id> holding .studio/layout.json. Null for any other project. */
export function layoutRootOf(vars: PathVars, id: string): string | null {
  const root = vars.roots[id];
  return root && existsSync(path.join(root, STUDIO_DIR, LAYOUT_MARKER)) ? root : null;
}
export function projectFiles(configDir: string, vars: PathVars, readdir: (d: string) => string[]) {
  const dir = path.join(configDir, 'projects');
  const files = new Map(readdir(dir).filter((n) => n.endsWith('.yaml')).map((n) => [n,path.join(dir,n)]));
  const flows = path.join(vars.PROJECTS,'_flows');
  if (existsSync(flows)) for (const d of readdirSync(flows, { withFileTypes: true })) {
    if (!d.isDirectory() || !ROOT_NAME.test(d.name)) continue;
    const file = localProjectFile(vars,d.name);
    if (existsSync(file)) files.set(d.name + '.yaml',file);
  }
  for (const id of Object.keys(vars.roots)) {
    if (!ROOT_NAME.test(id) || !layoutRootOf(vars, id)) continue;
    const file = localProjectFile(vars, id);
    if (existsSync(file)) files.set(id + '.yaml', file);
  }
  return files;
}
