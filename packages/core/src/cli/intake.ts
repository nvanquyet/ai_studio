import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { createIntakeIssue } from '../intake/create.js';
import { studioDataFor } from '../ops/studioData.js';

// Usage: tsx src/cli/intake.ts --project demo --department engineering --title "..." [--description "..."|--file path.md]
//        [--labels feature,bugfix] [--priority low|medium|high|critical] [--dry-run] [--plain-title]
// The single door for new work (also the console's "New task"): picks the assignee (department lead), a reviewer from another provider
// when possible, adds the CTO approval stage when labels/budget make the task L2, and creates the issue with a unique title.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const need = (n: string) => { const v = val(n); if (!v) { console.error(`missing --${n}`); process.exit(2); } return v; };

const here = path.dirname(fileURLToPath(import.meta.url));
const { studio, rules, projects } = loadConfig(path.resolve(here, '../../../../config'), (d) => readdirSync(d));
const project = projects.find((p) => p.id === need('project'));
if (!project) { console.error('unknown project'); process.exit(2); }
try {
  const r = await createIntakeIssue(new PaperclipClient(val('base')), studio, rules, project, {
    department: need('department'), title: need('title'), plainTitle: flag('plain-title'),
    description: val('file') ? readFileSync(val('file')!, 'utf8') : val('description'),
    labels: (val('labels') ?? '').split(','), priority: val('priority') as 'low' | 'medium' | 'high' | 'critical' | undefined,
  }, { dryRun: flag('dry-run'), company: val('company'), report: { dataDir: studioDataFor(path.resolve(here, '../../../../config')).vars.DATA, actor: 'CTO (intake CLI)' } });
  console.log(`level ${r.level}${r.reasons.length ? ' (' + r.reasons.join('; ') + ')' : ''}`);
  console.log(`assignee ${r.assignee}; reviewer ${r.reviewer ?? '(none)'}`);
  console.log('stages: ' + (r.stages.join(' -> ') || '(none)'));
  for (const w of r.warnings) console.log('warning: ' + w);
  if (r.created) console.log(`created ${r.identifier ?? r.id} (${r.id})`);
} catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(2); }
