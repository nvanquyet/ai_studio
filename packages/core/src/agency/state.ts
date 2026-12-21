import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { AccountsConfig } from '../accounts.js';
import type { ProjectConfig, Route, StudioConfig } from '../config.js';
import type { ApprovalRules } from '../classifier.js';
import { isInside, worktreeDirOf } from '../pathGuard.js';
import type { PathVars } from '../paths.js';
import { flowDirOf, reportsDirOf } from '../layout.js';

export const briefSchema = z.object({
  brief: z.string().max(900000), gdd: z.string().max(900000), reference: z.string().max(900000).default(''),
});
export type Brief = z.infer<typeof briefSchema>;
export interface Runtime {
  project: ProjectConfig; studio: StudioConfig; accounts: AccountsConfig; rules: ApprovalRules;
  routes: Record<string, Route>; worktrees: string; projectsRoot: string; api: string;
  /** The studio's ${DATA} folder: the web console reads CHANGES.md from here. */
  data?: string;
  /** ROOT/Reports of a studio-layout game: every step of the flow is written here. */
  reports?: string;
}
export type Message = { id: string; at: string; text: string; revision?: number };
export interface Control {
  id: string; running: boolean; revision: number; messages: Message[]; grants: string[]; pausedAgents: string[];
  /** Cards the Client holds: they get no new run until released. */
  hold?: string[];
  /** Card -> when the Client released it from park (ms). A card parked before that time runs again. */
  unpark?: Record<string, number>;
}
export type Evidence = {
  identifier: string; branch?: string; cwd?: string; head?: string; base?: string;
  files?: string[]; merged?: string; worker?: string; department?: string; account?: string;
  checks?: { digest: string; review?: string; test?: string; cto?: string };
  direction?: { revision: number; text: string; sent?: boolean; priorHead?: string };
  runs?: number; parkedAt?: number; recovery?: string; retries?: number; lastRun?: string; error?: string; retryAt?: number; frozen?: number; reviewFails?: number;
  /** Same error N times in a row on this card (guards.ts). */
  streak?: { key: string; count: number };
  /** Why the card is parked (shown in the console and Reports/ops). */
  parkedWhy?: string;
  /** when the card was parked (ms), to compare with a Client unpark */
  parkedOn?: number;
};
export interface State {
  phase: number; planned: number; responses: Message[]; issued: Record<string, string>;
  tasks: Record<string, Evidence>; quota: Record<string, number>; tokens: Record<string, number>;
  log: string[]; busy?: string; error?: string; retryAt?: number;
  seen?: string[]; synced?: string; suspended?: string[]; attempted?: number;
  gate?: { key: string; title: string }; finished?: boolean;
  focus?: string[]; milestone?: { at: number; head: string; ok: boolean; text: string }; reviewed: number[];
  /** Accounts taken out by a "down" error (CLI missing, signed out): account -> reason. Their time is in `quota`. */
  down?: Record<string, string>;
  /** Wake-up times of the last hour (the hourly run budget). */
  runLog?: number[];
  /** Runs a backlog item used on cards that were reset and re-issued: item id -> runs. */
  carry?: Record<string, number>;
  /** Same project-level error N times in a row (guards.ts); trips the auto-pause. */
  streak?: { key: string; count: number };
  /** Set when the dispatcher paused the project itself: the reason. Cleared by the next Start. */
  autoPaused?: string;
}
export const emptyState = (): State => ({
  phase: 0, planned: -1, responses: [], issued: {}, tasks: {}, quota: {}, tokens: {}, log: [], reviewed: [],
});
export function read<T>(file: string, fallback: T): T {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T : fallback;
}
export function atomic(file: string, data: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  renameSync(tmp, file);
}
export function control(dir: string, id: string): Control {
  const c = read<Control>(path.join(dir, 'control.json'), { id, running: false, revision: 0, messages: [], grants: [], pausedAgents: [] });
  if (c.id !== id) throw new Error('Flow belongs to a different project');
  return c;
}
export const stateOf = (dir: string) => read(path.join(dir, 'state.json'), emptyState());
export const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const instance = (vars: PathVars, p: ProjectConfig) => flowDirOf(p, vars.PROJECTS);
export function runtimePaths(vars: PathVars, project: ProjectConfig) {
  return { worktrees: worktreeDirOf(project, vars), projectsRoot: vars.PROJECTS, data: vars.DATA, ...(reportsDirOf(project) ? { reports: reportsDirOf(project)! } : {}) };
}
export function safeFile(root: string, rel: string) {
  const file = path.resolve(root, rel);
  if (!isInside(root, file) || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('Invalid project path');
  let parent = file;
  while (!existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
  if (existsSync(root) && !isInside(realpathSync(root), realpathSync(parent))) throw new Error('External link refused');
  return file;
}
export function readBrief(dir: string, project: ProjectConfig): Brief {
  const fromRepo = (rel: string) => {
    const f = safeFile(project.repo, rel);
    return existsSync(f) && statSync(f).size <= 900000 ? readFileSync(f, 'utf8') : '';
  };
  const file = path.join(dir, 'input.json');
  return existsSync(file) ? briefSchema.parse(read(file, {})) : {
    brief: fromRepo(project.flow?.brief ?? 'design/MASTER_BRIEF.md'),
    gdd: fromRepo(project.flow?.gdd ?? 'design/gdd/00-imported.md'),
    reference: fromRepo(project.flow?.reference ?? 'design/REFERENCE.md'),
  };
}
export function addLog(state: State, msg: string) {
  if (state.log.at(-1)?.slice(25) === msg) return;
  state.log = [...state.log.slice(-99), new Date().toISOString() + ' ' + msg.slice(0, 600)];
}
