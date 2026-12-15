import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadRoutines, departmentsForProfile, resolveAccount, checkProject } from '../index.js';
import { pathVarsFor } from '../paths.js';

// packages/core/src/cli -> ai-studio/config
const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(here, '../../../../config');

try {
  const { studio, accounts, projects, projectErrors } = loadConfig(configDir, (d) => readdirSync(d));
  for (const e of projectErrors) console.log(`  PROJECT NOT LOADED  ${path.basename(e.file)}: ${e.message}`);
  let pathProblems = 0;
  console.log(`config OK:${studio.departments.length} departments, ${Object.keys(accounts.accounts).length} accounts, ${projects.length} project(s)`);
  for (const p of projects) {
    const used = new Map<string, number>();
    for (const d of departmentsForProfile(studio, p.profile)) { const r = resolveAccount(studio, accounts, p, d); if (r) used.set(r.id, (used.get(r.id) ?? 0) + 1); }
    const list = [...used].map(([id, n]) => `${id} x${n}`).join(', ');
    console.log(`  project ${p.id} (${p.mode}, ${p.access}, base ${p.baseBranch}): ${p.access === 'read-only' ? 'no agents' : list}`);
    for (const problem of checkProject(p, studio, pathVarsFor(configDir))) { console.log(`    PATH PROBLEM  ${problem}`); pathProblems++; }
  }
  if (pathProblems || projectErrors.length) throw new Error(`${pathProblems} project path problem(s), ${projectErrors.length} project file(s) not loaded (see above)`);
  const routines = loadRoutines(configDir, studio);
  console.log(`  routines: ${routines.routines.length} (${routines.routines.filter((r) => r.cron).length} scheduled, timezone ${routines.timezone})`);
  for (const profile of Object.keys(studio.profiles)) {
    const depts = departmentsForProfile(studio, profile);
    const roles = depts.reduce((n, d) => n + d.roles.length, 0);
    console.log(`  profile ${profile.padEnd(9)} ${String(depts.length).padStart(2)} departments, ${String(roles).padStart(2)} roles`);
  }
} catch (e) {
  console.error('config INVALID\n' + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
}
