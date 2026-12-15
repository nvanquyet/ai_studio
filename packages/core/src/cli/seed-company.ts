import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathVarsFor } from '../paths.js';
import { projectGuard } from '../pathGuard.js';
import { loadConfig } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { seedCompany } from '../seed/apply.js';

// Usage: tsx src/cli/seed-company.ts --project demo [--dry-run] [--base http://127.0.0.1:3100/api]
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const personal = path.resolve(aiStudio, '..');

const { studio, accounts, projects } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const projectId = val('project');
const project = projects.find((p) => p.id === projectId);
if (!project) {
  console.error(`unknown --project "${projectId}". Known: ${projects.map((p) => p.id).join(', ')}`);
  process.exit(2);
}

// Agents may only work below ${PROJECTS} or a declared workspace root, never in a read-only reference nor in/above the studio itself.
const guard = projectGuard(studio, pathVarsFor(path.join(aiStudio, 'config')));

const report = await seedCompany(new PaperclipClient(val('base')), studio, accounts, project, guard, {
  dryRun: flag('dry-run'),
  log: (l) => console.log('  ' + l),
});

console.log(`${report.dryRun ? 'DRY RUN' : 'SEED'} company="${report.plan.company.name}" project=${project.id} profile=${project.profile}`);
for (const a of report.plan.agents) console.log(`  ${a.exists ? '=' : '+'} ${a.name}  [${a.create.adapterType}${a.create.adapterConfig.model ? ' ' + a.create.adapterConfig.model : ''}] -> ${a.reportsToKey ?? '(top)'}`);
for (const p of report.plan.problems) console.log('  PROBLEM  ' + p);
for (const w of report.plan.warnings) console.log('  warning  ' + w);
if (!report.dryRun) {
  console.log(`created ${report.created.length}, updated ${report.updated.length}, unchanged ${report.skippedExisting.length}`);
  for (const n of report.notReady) console.log(`  NOT READY ${n.name}: ${n.state}${n.error ? ' - ' + n.error : ''}`);
}
process.exit(report.plan.problems.length > 0 || report.notReady.length > 0 ? 1 : 0);
