import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadRoutines } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { seedProjectRoutines } from '../routines/routines.js';

// Usage: tsx src/cli/seed-routines.ts --project demo [--enable] [--dry-run] [--base http://127.0.0.1:3100/api]
// Creates or updates the project's scheduled routines (config/routines.yaml) in Paperclip. New routines are PAUSED unless --enable.
// The console's Projects tab does the same.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = path.resolve(here, '../../../../config');
const { studio, projects } = loadConfig(configDir, (d) => readdirSync(d));
const routines = loadRoutines(configDir, studio);
const project = projects.find((p) => p.id === val('project'));
if (!project) { console.error(`unknown --project. Known: ${projects.map((p) => p.id).join(', ')}`); process.exit(2); }
try {
  const rep = await seedProjectRoutines(new PaperclipClient(val('base')), studio, routines, project, { dryRun: flag('dry-run'), enable: flag('enable') });
  console.log(`${flag('dry-run') ? 'DRY RUN ' : ''}routines for ${project.id}: created ${rep.created.length}, updated ${rep.updated.length}, unchanged ${rep.unchanged.length}, skipped ${rep.skipped.length}`);
  for (const t of rep.created) console.log('  + ' + t);
  for (const t of rep.updated) console.log('  ~ ' + t);
  for (const s of rep.skipped) console.log(`  - ${s.title}: ${s.why}`);
  if (rep.created.length && !flag('enable') && !flag('dry-run')) console.log('new routines are PAUSED; resume them in the console (Routines tab) or run again with --enable');
} catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(2); }
