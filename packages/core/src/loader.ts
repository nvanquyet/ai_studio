import { setReportDir } from './ops/changeReport.js';
import { reportsDirOf } from './layout.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { ZodType } from 'zod';
import { studioSchema, projectSchema, type StudioConfig, type ProjectConfig } from './config.js';
import { approvalRulesSchema, type ApprovalRules } from './classifier.js';
import { accountsSchema, validateAccounts, type AccountsConfig } from './accounts.js';
import os from 'node:os';
import { expandVars, projectFiles, pathVarsFor, type PathVars } from './paths.js';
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
  /**
   * Project files that could not be loaded (bad schema, a ${ROOT:x} this machine has not declared, unknown profile). They are left out so one
   * broken project never takes the whole console down: config/projects is shared through git, data/roots.yaml is per machine.
   */
  projectErrors: { file: string; id: string; message: string }[];
}

/** Load config/studio.yaml, config/approval-rules.yaml and every config/projects/*.yaml under `configDir`. */
export function loadConfig(configDir: string, readdir: (d: string) => string[], homeDir: string = os.homedir()): LoadedConfig {
  const vars = pathVarsFor(configDir);
  const studio = loadYaml(path.join(configDir, 'studio.yaml'), studioSchema, vars);
  const rules = loadYaml(path.join(configDir, 'approval-rules.yaml'), approvalRulesSchema);
  const projects: ProjectConfig[] = []; const projectErrors: LoadedConfig['projectErrors'] = [];
  for (const [f, file] of projectFiles(configDir, vars, readdir)) {
    const id = f.replace(/\.yaml$/, '');
    try {
      const p = loadYaml(file, projectSchema, vars);
      if (id !== p.id) throw Error('File name must match project id');
      if (!(p.profile in studio.profiles)) throw new Error(`project "${p.id}" uses unknown profile "${p.profile}"`);
      projects.push(p);
      setReportDir(p.id, reportsDirOf(p));
    } catch (e) { projectErrors.push({ file, id, message: e instanceof Error ? e.message : String(e) }); }
  }
  const accounts = loadYaml(path.join(configDir, 'accounts.yaml'), accountsSchema, vars);
  const issues = validateAccounts(studio, accounts, projects, homeDir, { persisted: true });
  if (issues.length > 0) throw new Error('accounts.yaml / project accounts:\n' + issues.map((i) => `  - ${i.where}: ${i.message}`).join('\n'));
  return { studio, rules, accounts, projects, projectErrors };
}

/** Load config/routines.yaml and check every agent it names exists in the studio config. */
export function loadRoutines(configDir: string, studio: StudioConfig): RoutinesConfig {
  const routines = loadYaml(path.join(configDir, 'routines.yaml'), routinesSchema);
  const problems = validateRoutines(routines, studio);
  if (problems.length > 0) throw new Error('routines.yaml:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  return routines;
}
