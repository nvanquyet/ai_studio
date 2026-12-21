import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { routesFor } from '../accounts.js';
import type { ProjectConfig } from '../config.js';
import type { LoadedConfig } from '../loader.js';
import { checkProject, isInside } from '../pathGuard.js';
import { layoutPaths } from '../layout.js';
import { localProjectFile, type PathVars } from '../paths.js';
import { atomic, control, instance, read, runtimePaths, stateOf, type Runtime } from './state.js';

const source = fileURLToPath(new URL('..', import.meta.url));
const install = path.resolve(source, '../../..');
const runtimeFiles = ['agency/state', 'agency/roadmap', 'agency/engine', 'agency/workspace', 'agency/planner', 'agency/guards', 'agency/inputCheck',
  'accounts', 'config', 'pathGuard', 'layout', 'classifier', 'glob', 'gate/git', 'gate/mergeGate', 'security/secrets',
  'paperclip/client', 'seed/plan', 'seed/apply', 'ops/changeReport'];
/** Bump when the dispatcher's behaviour changes: a paused project's frozen copy is refreshed to it on the next prepare. */
export const ENGINE_VERSION = 2;

// Run a frozen copy. Never copy sessions, keys, logs, Git metadata or another game's files.
// A copy made by an older engine is refreshed while the project is paused (state, inputs and config are kept); a running copy is never touched.
function copyEngine(dir: string, running: boolean) {
  const stamp = path.join(dir, 'engine.json');
  if (existsSync(stamp) && (running || read<{ version?: number }>(stamp, {}).version === ENGINE_VERSION)) return;
  const core = path.join(dir, 'packages/core/src');
  mkdirSync(core, { recursive: true });
  const zod = path.dirname(createRequire(import.meta.url).resolve('zod/package.json'));
  cpSync(realpathSync(zod), path.join(dir, 'node_modules/zod'), { recursive: true });
  for (const module of runtimeFiles) {
    const file = path.join(core, module + '.js');
    mkdirSync(path.dirname(file), { recursive: true });
    const { outputText } = ts.transpileModule(readFileSync(path.join(source, module + '.ts'), 'utf8'),
      { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } });
    writeFileSync(file, outputText);
  }
  for (const file of ['dispatcher.mjs', 'reviews.mjs', 'agyWorker.mjs']) cpSync(path.join(install, 'scripts', file), path.join(dir, 'scripts', file));
  cpSync(path.join(source, 'review/agyReview.mjs'), path.join(core, 'review/agyReview.mjs'));
  cpSync(path.join(source, 'review/agyReview.mjs'), path.join(dir, 'scripts/agyReview.mjs'));
  for (const folder of ['agents', 'skills']) cpSync(path.join(install, folder), path.join(dir, folder), { recursive: true });
  atomic(path.join(dir, 'package.json'), { private: true, type: 'module' });
  atomic(stamp, { createdAt: new Date().toISOString(), version: ENGINE_VERSION });
}

export function prepareInstance(vars: PathVars, cfg: LoadedConfig, project: ProjectConfig, api: string) {
  if (project.access !== 'write') throw Error('Read-only project');
  const errors = checkProject(project, cfg.studio, vars);
  if (errors.length) throw Error(errors.join(', '));
  const dir = instance(vars, project);
  const parent = path.dirname(dir);
  if (isInside(project.repo, parent) || isInside(parent, project.repo) || isInside(vars.STUDIO_ROOT, dir)) throw Error('The isolated runtime must be outside the repo and studio');
  mkdirSync(parent, { recursive: true });
  // The flow copy lives under ${PROJECTS}/_flows, or under ROOT/.studio/_flows for a studio-layout game.
  const base = project.layout ? layoutPaths(project.layout).studio : vars.PROJECTS;
  if (!isInside(realpathSync(base), realpathSync(parent)) || (existsSync(dir) && path.relative(realpathSync(parent), realpathSync(dir)) !== project.id)) throw Error('Invalid instance link');
  const c = control(dir, project.id);
  copyEngine(dir, c.running);
  const yaml = localProjectFile(vars, project.id);
  if (!project.layout && !existsSync(yaml)) {
    const seed = path.join(vars.STUDIO_ROOT,'config','projects',project.id + '.yaml');
    if (existsSync(seed)) cpSync(seed, yaml);
  }
  const runtime: Runtime = {
    project, studio: cfg.studio, accounts: cfg.accounts, rules: cfg.rules, api,
    routes: routesFor(cfg.studio, cfg.accounts, project), ...runtimePaths(vars, project),
  };
  const file = path.join(dir, 'runtime.json');
  const previous = read<Runtime | null>(file, null);
  const activation = (r: Runtime) => JSON.stringify(Object.entries(r.routes).map(([k,t]) => [k,t.mode,t.fromPhase]));
  const state = stateOf(dir);
  if (previous && state.planned >= 0 && !state.finished && activation(previous) !== activation(runtime)) c.revision++;
  if (!previous || JSON.stringify(previous) !== JSON.stringify(runtime)) atomic(file, runtime);
  atomic(path.join(dir,'control.json'), c);
  return dir;
}
