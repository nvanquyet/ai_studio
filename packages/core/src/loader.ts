import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { ZodType } from 'zod';
import { studioSchema, projectSchema, type StudioConfig, type ProjectConfig } from './config.js';
import { approvalRulesSchema, type ApprovalRules } from './classifier.js';
import { accountsSchema, validateAccounts, type AccountsConfig } from './accounts.js';
import os from 'node:os';
import { expandVars, pathVarsFor, type PathVars } from './paths.js';
import { routinesSchema, validateRoutines, type RoutinesConfig } from './routines/routines.js';

function formatIssues(file: string, err: { issues: { path: (string | number)[]; message: string }[] }): string {
  const lines = err.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  return `${file}:\n${lines.join('\n')}`;
}

/** Read a YAML file and validate it. Throws one Error listing every problem. */
export function loadYaml<T>(file: string, schema: ZodType<T, any, any>, vars?: PathVars): T {
  const raw = expandVars(parse(readFileSync(file, 'utf8')) as unknown, vars);
  const res = schema.safeParse(raw);
  if (!res.success) throw new Error(formatIssues(file, res.error));
  return res.data;
}

export interface LoadedConfig {
  studio: StudioConfig;
  rules: ApprovalRules;
  accounts: AccountsConfig;
  projects: ProjectConfig[];
}

/** Load config/studio.yaml, config/approval-rules.yaml and every config/projects/*.yaml under `configDir`. */
export function loadConfig(configDir: string, readdir: (d: string) => string[], homeDir: string = os.homedir()): LoadedConfig {
  const vars = pathVarsFor(configDir);
  const studio = loadYaml(path.join(configDir, 'studio.yaml'), studioSchema, vars);
  const rules = loadYaml(path.join(configDir, 'approval-rules.yaml'), approvalRulesSchema);
  const projectsDir = path.join(configDir, 'projects');
  const projects = readdir(projectsDir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => loadYaml(path.join(projectsDir, f), projectSchema, vars));
  for (const p of projects) {
    if (!(p.profile in studio.profiles)) {
      throw new Error(`project "${p.id}" uses unknown profile "${p.profile}"`);
    }
  }
  const accounts = loadYaml(path.join(configDir, 'accounts.yaml'), accountsSchema, vars);
  const issues = validateAccounts(studio, accounts, projects, homeDir);
  if (issues.length > 0) throw new Error('accounts.yaml / project accounts:\n' + issues.map((i) => `  - ${i.where}: ${i.message}`).join('\n'));
  return { studio, rules, accounts, projects };
}

/** Load config/routines.yaml and check every agent it names exists in the studio config. */
export function loadRoutines(configDir: string, studio: StudioConfig): RoutinesConfig {
  const routines = loadYaml(path.join(configDir, 'routines.yaml'), routinesSchema);
  const problems = validateRoutines(routines, studio);
  if (problems.length > 0) throw new Error('routines.yaml:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  return routines;
}
